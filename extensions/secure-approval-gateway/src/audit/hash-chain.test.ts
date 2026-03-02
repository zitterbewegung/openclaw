import { describe, expect, it } from "vitest";
import { computeEntryHash, verifyChain } from "./hash-chain.js";
import type { AuditEntry } from "./types.js";

function makeEntry(seq: number, previousHash: string): AuditEntry {
  const base = {
    seq,
    timestamp: new Date().toISOString(),
    previousHash,
    event: "request_created" as const,
    requestId: `req-${seq}`,
    toolName: "test_tool",
    status: "pending" as const,
  };
  const entryHash = computeEntryHash(base);
  return { ...base, entryHash };
}

describe("computeEntryHash", () => {
  it("returns a 64-char hex string", () => {
    const hash = computeEntryHash({
      seq: 0,
      timestamp: "2026-01-01T00:00:00Z",
      previousHash: "",
      event: "request_created",
      requestId: "test",
      toolName: "tool",
      status: "pending",
    });
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is deterministic", () => {
    const entry = {
      seq: 0,
      timestamp: "2026-01-01T00:00:00Z",
      previousHash: "",
      event: "request_created" as const,
      requestId: "test",
      toolName: "tool",
      status: "pending" as const,
    };
    expect(computeEntryHash(entry)).toBe(computeEntryHash(entry));
  });

  it("changes when content changes", () => {
    const base = {
      seq: 0,
      timestamp: "2026-01-01T00:00:00Z",
      previousHash: "",
      event: "request_created" as const,
      requestId: "test",
      toolName: "tool",
      status: "pending" as const,
    };
    const modified = { ...base, requestId: "different" };
    expect(computeEntryHash(base)).not.toBe(computeEntryHash(modified));
  });
});

describe("verifyChain", () => {
  it("returns -1 for empty chain", () => {
    expect(verifyChain([])).toBe(-1);
  });

  it("returns -1 for valid single-entry chain", () => {
    const entry = makeEntry(0, "");
    expect(verifyChain([entry])).toBe(-1);
  });

  it("returns -1 for valid multi-entry chain", () => {
    const e0 = makeEntry(0, "");
    const e1 = makeEntry(1, e0.entryHash);
    const e2 = makeEntry(2, e1.entryHash);
    expect(verifyChain([e0, e1, e2])).toBe(-1);
  });

  it("detects broken hash chain linkage", () => {
    const e0 = makeEntry(0, "");
    const e1 = makeEntry(1, "wrong-hash");
    expect(verifyChain([e0, e1])).toBe(1);
  });

  it("detects tampered entry hash", () => {
    const e0 = makeEntry(0, "");
    const tampered = { ...e0, entryHash: "0".repeat(64) };
    expect(verifyChain([tampered])).toBe(0);
  });

  it("detects wrong sequence", () => {
    const e0 = makeEntry(0, "");
    const e1 = { ...makeEntry(1, e0.entryHash), seq: 5 };
    // Recompute hash with wrong seq to isolate seq check
    const { entryHash: _, ...rest } = e1;
    const rehashed = { ...rest, entryHash: computeEntryHash(rest) };
    expect(verifyChain([e0, rehashed])).toBe(1);
  });

  it("detects first entry with non-empty previousHash", () => {
    const e0 = makeEntry(0, "should-be-empty");
    expect(verifyChain([e0])).toBe(0);
  });
});
