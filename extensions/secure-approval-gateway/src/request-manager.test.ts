import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuditLog } from "./audit/audit-log.js";
import { generateSalt } from "./crypto/at-rest.js";
import { RequestManager } from "./request-manager.js";
import type { ApprovalTransport, SignalReply } from "./transport/types.js";
import type { ApprovalGatewayConfig } from "./types.js";

const masterKey = "test-key-for-request-manager-tests!!";
const testSalt = generateSalt();

function tempAuditPath(): string {
  return join(tmpdir(), `sag-rm-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
}

function makeConfig(overrides?: Partial<ApprovalGatewayConfig>): ApprovalGatewayConfig {
  return {
    enabled: true,
    signal: {
      baseUrl: "http://127.0.0.1:8080",
      account: "+15551111111",
      approverNumber: "+15552222222",
      transport: "signal-cli",
    },
    highRiskTools: ["exec_*"],
    requestExpiryMs: 5000,
    voipEscalation: { enabled: false, escalateAfterMs: 30_000 },
    rateLimiting: {
      maxPendingRequests: 5,
      maxRequestsPerMinute: 10,
      cooldownAfterDenyMs: 1000,
    },
    encryption: { keySource: "env", keyEnvVar: "SAG_MASTER_KEY" },
    allowedApproverNumbers: ["+15552222222"],
    redactParams: true,
    audit: { logDir: tmpdir() },
    ...overrides,
  };
}

function makeTransport(): ApprovalTransport & { sendRequest: ReturnType<typeof vi.fn> } {
  return { sendRequest: vi.fn().mockResolvedValue(true) };
}

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe("RequestManager", () => {
  const paths: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const p of paths) {
      if (existsSync(p)) rmSync(p);
    }
    paths.length = 0;
  });

  it("creates a request and sends via transport", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const config = makeConfig();
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({ config, transport, auditLog, logger });

    // Start the request in background, then immediately resolve it
    const resultPromise = rm.createAndAwait("exec_shell", { cmd: "rm -rf /" });

    // Give it a tick to send
    await new Promise((r) => setTimeout(r, 50));

    expect(transport.sendRequest).toHaveBeenCalledOnce();
    const call = transport.sendRequest.mock.calls[0]![0];
    expect(call.toolName).toBe("exec_shell");
    expect(call.redactParams).toBe(true);

    // Simulate approval reply
    const requestId = call.requestId as string;
    const otc = call.otc as string;
    rm.handleReply({
      sender: "+15552222222",
      decision: "approved",
      requestId,
      otc,
      timestamp: Date.now(),
    });

    const result = await resultPromise;
    expect(result).not.toBeNull();
    expect(result!.decision).toBe("approved");
  });

  it("returns null when transport fails (fail closed)", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    transport.sendRequest.mockResolvedValue(false);
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    const result = await rm.createAndAwait("exec_shell", {});
    expect(result).toBeNull();
  });

  it("rejects reply from unauthorized sender", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    const resultPromise = rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 50));

    const call = transport.sendRequest.mock.calls[0]![0];
    rm.handleReply({
      sender: "+15559999999", // unauthorized
      decision: "approved",
      requestId: call.requestId as string,
      otc: call.otc as string,
      timestamp: Date.now(),
    });

    // Should warn but not resolve
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("unauthorized sender"));

    // Cleanup
    rm.shutdown();
    const result = await resultPromise;
    expect(result).toBeNull();
  });

  it("rejects reply with wrong OTC", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    const resultPromise = rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 50));

    const call = transport.sendRequest.mock.calls[0]![0];
    rm.handleReply({
      sender: "+15552222222",
      decision: "approved",
      requestId: call.requestId as string,
      otc: "000000", // wrong
      timestamp: Date.now(),
    });

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Invalid OTC"));

    rm.shutdown();
    const result = await resultPromise;
    expect(result).toBeNull();
  });

  it("auto-denies after max OTC attempts (C-1 brute-force protection)", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    const resultPromise = rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 50));

    const call = transport.sendRequest.mock.calls[0]![0];
    const requestId = call.requestId as string;

    // Send 3 bad OTC attempts
    for (let i = 0; i < 3; i++) {
      rm.handleReply({
        sender: "+15552222222",
        decision: "approved",
        requestId,
        otc: "000000",
        timestamp: Date.now(),
      });
    }

    // Should auto-deny after 3 failed attempts
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Max OTC attempts exceeded"));

    const result = await resultPromise;
    expect(result).toBeNull();
  });

  it("lists pending requests", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 50));

    const pending = rm.listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.toolName).toBe("exec_shell");

    rm.shutdown();
  });

  it("interactive escalation succeeds and resolves request", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const config = makeConfig({
      voipEscalation: {
        enabled: true,
        escalateAfterMs: 100,
        toNumber: "+15552222222",
        interactive: true,
      },
      requestExpiryMs: 10_000,
    });

    // Mock that captures the OTC from the call and returns it as approved
    const interactiveEscalation = {
      attemptApproval: vi
        .fn()
        .mockImplementation(async (_to: string, _reqId: string, _tool: string, otc: string) => ({
          decision: "approved" as const,
          otc,
          transcript: "approve " + otc,
        })),
    };

    // Escalation timer requires this.escalation to be set
    const escalation = {
      escalate: vi.fn().mockResolvedValue({ ok: true }),
    };

    const rm = new RequestManager({
      config,
      transport,
      auditLog,
      logger,
      escalation,
      interactiveEscalation: interactiveEscalation as never,
    });

    const resultPromise = rm.createAndAwait("exec_shell", {});

    // Wait for escalation timer to fire + processing
    await new Promise((r) => setTimeout(r, 300));

    const result = await resultPromise;
    expect(result).not.toBeNull();
    expect(result!.decision).toBe("approved");
    expect(interactiveEscalation.attemptApproval).toHaveBeenCalledWith(
      "+15552222222",
      expect.any(String),
      "exec_shell",
      expect.any(String),
    );
  });

  it("interactive escalation failure falls back to notification", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const config = makeConfig({
      voipEscalation: {
        enabled: true,
        escalateAfterMs: 50,
        toNumber: "+15552222222",
        interactive: true,
      },
      requestExpiryMs: 10_000,
    });

    const interactiveEscalation = {
      attemptApproval: vi.fn().mockResolvedValue(null),
    };

    const escalation = {
      escalate: vi.fn().mockResolvedValue({ ok: true }),
    };

    const rm = new RequestManager({
      config,
      transport,
      auditLog,
      logger,
      interactiveEscalation: interactiveEscalation as never,
      escalation,
    });

    rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 30));

    // Wait for escalation timer + processing
    await new Promise((r) => setTimeout(r, 150));

    // Interactive failed (returned null), should fall back to notification
    expect(interactiveEscalation.attemptApproval).toHaveBeenCalled();
    expect(escalation.escalate).toHaveBeenCalled();

    rm.shutdown();
  });

  it("shutdown denies all pending (fail closed)", async () => {
    const path = tempAuditPath();
    paths.push(path);
    const transport = makeTransport();
    const auditLog = new AuditLog(path, masterKey, testSalt);

    const rm = new RequestManager({
      config: makeConfig(),
      transport,
      auditLog,
      logger,
    });

    const resultPromise = rm.createAndAwait("exec_shell", {});
    await new Promise((r) => setTimeout(r, 50));

    rm.shutdown();
    const result = await resultPromise;
    expect(result).toBeNull();
  });
});
