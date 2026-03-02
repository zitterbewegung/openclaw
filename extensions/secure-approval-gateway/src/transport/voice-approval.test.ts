import { describe, expect, it, vi } from "vitest";
import { InteractiveEscalationTransport } from "./voice-approval.js";
import type { CallGateway, VoiceApprovalConfig } from "./voice-approval.js";

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

function defaultConfig(overrides?: Partial<VoiceApprovalConfig>): VoiceApprovalConfig {
  return {
    maxRetries: 3,
    listenTimeoutMs: 15_000,
    callTimeoutMs: 120_000,
    ...overrides,
  };
}

function mockGateway(overrides?: Partial<CallGateway>): CallGateway {
  return {
    initiate: vi.fn().mockResolvedValue({ callId: "call-123" }),
    continue: vi.fn().mockResolvedValue({ transcript: "approve four eight three two nine one" }),
    speak: vi.fn().mockResolvedValue(true),
    end: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("InteractiveEscalationTransport", () => {
  it("starts in idle state", () => {
    const transport = new InteractiveEscalationTransport(
      mockGateway(),
      defaultConfig(),
      noopLogger(),
    );
    expect(transport.getState()).toBe("idle");
  });

  it("completes approval flow successfully", async () => {
    const gateway = mockGateway();
    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).not.toBeNull();
    expect(result!.decision).toBe("approved");
    expect(result!.otc).toBe("483291");
    expect(result!.transcript).toBe("approve four eight three two nine one");

    // Verify call flow
    expect(gateway.initiate).toHaveBeenCalledWith({
      to: "+15559876543",
      message: expect.stringContaining("exec_shell"),
      mode: "conversation",
    });
    expect(gateway.continue).toHaveBeenCalledOnce();
    expect(gateway.speak).toHaveBeenCalledWith({
      callId: "call-123",
      text: expect.stringContaining("confirmed"),
    });
    expect(gateway.end).toHaveBeenCalledWith({ callId: "call-123" });
  });

  it("handles denial", async () => {
    const gateway = mockGateway({
      continue: vi.fn().mockResolvedValue({ transcript: "deny four eight three two nine one" }),
    });
    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).not.toBeNull();
    expect(result!.decision).toBe("denied");
    expect(result!.otc).toBe("483291");
  });

  it("retries on unclear speech", async () => {
    let callCount = 0;
    const gateway = mockGateway({
      continue: vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount <= 2) {
          return { transcript: "um hello what" }; // unclear
        }
        return { transcript: "approve four eight three two nine one" }; // clear on 3rd try
      }),
    });

    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).not.toBeNull();
    expect(result!.decision).toBe("approved");
    expect(gateway.continue).toHaveBeenCalledTimes(3);
  });

  it("fails after max retries", async () => {
    const gateway = mockGateway({
      continue: vi.fn().mockResolvedValue({ transcript: "um I don't know" }),
    });

    const transport = new InteractiveEscalationTransport(
      gateway,
      defaultConfig({ maxRetries: 2 }),
      noopLogger(),
    );

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).toBeNull();
    expect(gateway.continue).toHaveBeenCalledTimes(2);
    expect(gateway.speak).toHaveBeenCalledWith({
      callId: "call-123",
      text: expect.stringContaining("Unable to process"),
    });
    expect(gateway.end).toHaveBeenCalled();
  });

  it("fails when call initiation fails", async () => {
    const gateway = mockGateway({
      initiate: vi.fn().mockResolvedValue(null),
    });

    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).toBeNull();
  });

  it("handles no transcript response", async () => {
    const gateway = mockGateway({
      continue: vi.fn().mockResolvedValue(null),
    });

    const transport = new InteractiveEscalationTransport(
      gateway,
      defaultConfig({ maxRetries: 1 }),
      noopLogger(),
    );

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).toBeNull();
  });

  it("returns to idle after completion", async () => {
    const transport = new InteractiveEscalationTransport(
      mockGateway(),
      defaultConfig(),
      noopLogger(),
    );

    await transport.attemptApproval("+15559876543", "req-123", "exec_shell", "483291");

    expect(transport.getState()).toBe("idle");
  });

  it("returns to idle after failure", async () => {
    const gateway = mockGateway({
      initiate: vi.fn().mockResolvedValue(null),
    });

    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    await transport.attemptApproval("+15559876543", "req-123", "exec_shell", "483291");

    expect(transport.getState()).toBe("idle");
  });

  it("handles gateway errors gracefully", async () => {
    const gateway = mockGateway({
      continue: vi.fn().mockRejectedValue(new Error("Call dropped")),
    });

    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).toBeNull();
    expect(transport.getState()).toBe("idle");
  });

  it("speaks OTC in word format", async () => {
    const gateway = mockGateway();
    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    await transport.attemptApproval("+15559876543", "req-123", "exec_shell", "483291");

    const continueCall = (gateway.continue as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const prompt = (continueCall[0] as { prompt: string }).prompt;
    expect(prompt).toContain("four, eight, three, two, nine, one");
  });

  it("includes tool name in greeting", async () => {
    const gateway = mockGateway();
    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    await transport.attemptApproval("+15559876543", "req-123", "dangerous_tool", "111111");

    expect(gateway.initiate).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("dangerous_tool"),
      }),
    );
  });

  it("rejects concurrent approval attempts", async () => {
    const gateway = mockGateway({
      // Slow initiate to keep first call in progress
      initiate: vi
        .fn()
        .mockImplementation(
          () => new Promise((resolve) => setTimeout(() => resolve({ callId: "call-1" }), 50)),
        ),
    });
    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const p1 = transport.attemptApproval("+15559876543", "req-1", "tool_a", "111111");
    // Second call while first is in progress
    const p2 = transport.attemptApproval("+15559876543", "req-2", "tool_b", "222222");

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r2).toBeNull(); // second attempt rejected
    expect(gateway.initiate).toHaveBeenCalledTimes(1);
  });

  it("handles raw digit OTC response", async () => {
    const gateway = mockGateway({
      continue: vi.fn().mockResolvedValue({ transcript: "approve 483291" }),
    });

    const transport = new InteractiveEscalationTransport(gateway, defaultConfig(), noopLogger());

    const result = await transport.attemptApproval(
      "+15559876543",
      "req-123",
      "exec_shell",
      "483291",
    );

    expect(result).not.toBeNull();
    expect(result!.decision).toBe("approved");
    expect(result!.otc).toBe("483291");
  });
});
