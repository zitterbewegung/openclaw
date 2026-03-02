import { describe, expect, it } from "vitest";
import {
  canTransition,
  isTerminal,
  transitionToDecision,
  transitionToExpired,
} from "./state-machine.js";
import type { ApprovalRequest } from "./types.js";

function makeRequest(overrides?: Partial<ApprovalRequest>): ApprovalRequest {
  return {
    id: "test-id",
    toolName: "test_tool",
    params: {},
    otcHash: "abc123",
    status: "pending",
    createdAt: 1000,
    expiresAt: 2000,
    escalated: false,
    ...overrides,
  };
}

describe("canTransition", () => {
  it("allows pending -> approved", () => {
    expect(canTransition("pending", "approved")).toBe(true);
  });

  it("allows pending -> denied", () => {
    expect(canTransition("pending", "denied")).toBe(true);
  });

  it("allows pending -> expired", () => {
    expect(canTransition("pending", "expired")).toBe(true);
  });

  it("disallows approved -> anything", () => {
    expect(canTransition("approved", "denied")).toBe(false);
    expect(canTransition("approved", "pending")).toBe(false);
    expect(canTransition("approved", "expired")).toBe(false);
  });

  it("disallows denied -> anything", () => {
    expect(canTransition("denied", "approved")).toBe(false);
  });

  it("disallows expired -> anything", () => {
    expect(canTransition("expired", "approved")).toBe(false);
  });
});

describe("transitionToDecision", () => {
  it("approves pending request within expiry", () => {
    const req = makeRequest();
    const result = transitionToDecision(req, "approved", "sender", 1500);
    expect(result).toEqual({ ok: true, newStatus: "approved" });
  });

  it("denies pending request within expiry", () => {
    const req = makeRequest();
    const result = transitionToDecision(req, "denied", "sender", 1500);
    expect(result).toEqual({ ok: true, newStatus: "denied" });
  });

  it("rejects decision on already resolved request", () => {
    const req = makeRequest({ status: "approved" });
    const result = transitionToDecision(req, "denied", "sender", 1500);
    expect(result.ok).toBe(false);
  });

  it("rejects decision on expired request", () => {
    const req = makeRequest();
    const result = transitionToDecision(req, "approved", "sender", 3000);
    expect(result.ok).toBe(false);
  });
});

describe("transitionToExpired", () => {
  it("expires pending request past expiry time", () => {
    const req = makeRequest();
    const result = transitionToExpired(req, 3000);
    expect(result).toEqual({ ok: true, newStatus: "expired" });
  });

  it("rejects expiry before expiry time", () => {
    const req = makeRequest();
    const result = transitionToExpired(req, 1500);
    expect(result.ok).toBe(false);
  });

  it("rejects expiry on already resolved request", () => {
    const req = makeRequest({ status: "denied" });
    const result = transitionToExpired(req, 3000);
    expect(result.ok).toBe(false);
  });
});

describe("isTerminal", () => {
  it("pending is not terminal", () => {
    expect(isTerminal("pending")).toBe(false);
  });

  it("approved is terminal", () => {
    expect(isTerminal("approved")).toBe(true);
  });

  it("denied is terminal", () => {
    expect(isTerminal("denied")).toBe(true);
  });

  it("expired is terminal", () => {
    expect(isTerminal("expired")).toBe(true);
  });
});
