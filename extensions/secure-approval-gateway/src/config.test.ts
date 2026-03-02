import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";

describe("parseConfig", () => {
  it("returns defaults for empty input", () => {
    const config = parseConfig({});
    expect(config.enabled).toBe(false);
    expect(config.signal.baseUrl).toBe("http://127.0.0.1:8080");
    expect(config.requestExpiryMs).toBe(120_000);
    expect(config.redactParams).toBe(true);
    expect(config.rateLimiting.maxPendingRequests).toBe(5);
    expect(config.rateLimiting.maxRequestsPerMinute).toBe(10);
    expect(config.encryption.keySource).toBe("env");
    expect(config.encryption.keyEnvVar).toBe("SAG_MASTER_KEY");
  });

  it("parses valid full config", () => {
    const config = parseConfig({
      enabled: true,
      signal: {
        baseUrl: "http://localhost:9090",
        account: "+15551234567",
        approverNumber: "+15559876543",
      },
      highRiskTools: ["dangerous_*", "exec_shell"],
      requestExpiryMs: 60_000,
      redactParams: false,
    });
    expect(config.enabled).toBe(true);
    expect(config.signal.baseUrl).toBe("http://localhost:9090");
    expect(config.highRiskTools).toEqual(["dangerous_*", "exec_shell"]);
    expect(config.requestExpiryMs).toBe(60_000);
    expect(config.redactParams).toBe(false);
  });

  it("defaults allowedApproverNumbers to approverNumber", () => {
    const config = parseConfig({
      signal: { account: "+15551234567", approverNumber: "+15559876543" },
    });
    expect(config.allowedApproverNumbers).toEqual(["+15559876543"]);
  });

  it("uses explicit allowedApproverNumbers when provided", () => {
    const config = parseConfig({
      signal: { account: "+15551234567", approverNumber: "+15559876543" },
      allowedApproverNumbers: ["+15551111111", "+15552222222"],
    });
    expect(config.allowedApproverNumbers).toEqual(["+15551111111", "+15552222222"]);
  });

  it("rejects expiry below minimum", () => {
    expect(() => parseConfig({ requestExpiryMs: 1000 })).toThrow();
  });

  it("rejects invalid phone number format", () => {
    expect(() =>
      parseConfig({
        signal: { account: "not-a-number", approverNumber: "+15559876543" },
      }),
    ).toThrow();
  });

  it("defaults transport to signal-cli", () => {
    const config = parseConfig({});
    expect(config.signal.transport).toBe("signal-cli");
  });

  it("parses libsignal transport config", () => {
    const config = parseConfig({
      signal: {
        account: "+15551234567",
        approverNumber: "+15559876543",
        transport: "libsignal",
        libsignal: { storePath: "/tmp/store.enc", environment: "staging" },
      },
    });
    expect(config.signal.transport).toBe("libsignal");
    expect(config.signal.libsignal?.storePath).toBe("/tmp/store.enc");
    expect(config.signal.libsignal?.environment).toBe("staging");
  });

  it("parses interactive voip escalation config", () => {
    const config = parseConfig({
      signal: { account: "+15551234567", approverNumber: "+15559876543" },
      voipEscalation: {
        enabled: true,
        escalateAfterMs: 30_000,
        interactive: true,
        maxRetries: 5,
        listenTimeoutMs: 20_000,
        callTimeoutMs: 180_000,
      },
    });
    expect(config.voipEscalation.interactive).toBe(true);
    expect(config.voipEscalation.maxRetries).toBe(5);
    expect(config.voipEscalation.listenTimeoutMs).toBe(20_000);
    expect(config.voipEscalation.callTimeoutMs).toBe(180_000);
  });

  it("defaults interactive escalation fields", () => {
    const config = parseConfig({
      voipEscalation: { enabled: true, escalateAfterMs: 30_000 },
    });
    expect(config.voipEscalation.interactive).toBe(false);
    expect(config.voipEscalation.maxRetries).toBe(3);
    expect(config.voipEscalation.listenTimeoutMs).toBe(15_000);
    expect(config.voipEscalation.callTimeoutMs).toBe(120_000);
  });
});
