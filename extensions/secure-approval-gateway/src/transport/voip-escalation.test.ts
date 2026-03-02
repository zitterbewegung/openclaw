import { describe, expect, it, vi } from "vitest";
import { createVoipEscalation } from "./voip-escalation.js";

describe("createVoipEscalation", () => {
  it("calls gateway with correct params", async () => {
    const mockCaller = vi.fn().mockResolvedValue({ ok: true });
    const escalation = createVoipEscalation(mockCaller);

    const result = await escalation.escalate({
      requestId: "req-1",
      toolName: "exec_shell",
      toNumber: "+15551234567",
    });

    expect(result).toBe(true);
    expect(mockCaller).toHaveBeenCalledWith("voicecall.initiate", {
      to: "+15551234567",
      message: expect.stringContaining("exec_shell"),
      mode: "notify",
    });
  });

  it("returns false on gateway failure", async () => {
    const mockCaller = vi.fn().mockResolvedValue({ ok: false, error: "not available" });
    const escalation = createVoipEscalation(mockCaller);

    const result = await escalation.escalate({
      requestId: "req-1",
      toolName: "tool",
      toNumber: "+15551234567",
    });

    expect(result).toBe(false);
  });

  it("returns false on exception", async () => {
    const mockCaller = vi.fn().mockRejectedValue(new Error("network error"));
    const escalation = createVoipEscalation(mockCaller);

    const result = await escalation.escalate({
      requestId: "req-1",
      toolName: "tool",
      toNumber: "+15551234567",
    });

    expect(result).toBe(false);
  });

  it("message contains request ID", async () => {
    const mockCaller = vi.fn().mockResolvedValue({ ok: true });
    const escalation = createVoipEscalation(mockCaller);

    await escalation.escalate({
      requestId: "unique-req-id",
      toolName: "tool",
      toNumber: "+15551234567",
    });

    const message = mockCaller.mock.calls[0]![1].message as string;
    expect(message).toContain("unique-req-id");
  });
});
