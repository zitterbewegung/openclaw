import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSalt } from "../crypto/at-rest.js";
import { AuditLog } from "./audit-log.js";
import { verifyChain } from "./hash-chain.js";

const masterKey = "test-key-for-audit-log-tests-long!";
// Use a fixed salt so the same derived key is used across instances in tests
const testSalt = generateSalt();

function tempPath(): string {
  return join(
    tmpdir(),
    `sag-audit-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
  );
}

describe("AuditLog", () => {
  const paths: string[] = [];

  afterEach(() => {
    for (const p of paths) {
      if (existsSync(p)) rmSync(p);
    }
    paths.length = 0;
  });

  it("creates file and appends entries", () => {
    const path = tempPath();
    paths.push(path);
    const log = new AuditLog(path, masterKey, testSalt);

    const entry = log.append({
      event: "request_created",
      requestId: "req-1",
      toolName: "exec_shell",
      status: "pending",
    });

    expect(entry.seq).toBe(0);
    expect(entry.previousHash).toBe("");
    expect(entry.entryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(path)).toBe(true);
  });

  it("maintains hash chain across entries", () => {
    const path = tempPath();
    paths.push(path);
    const log = new AuditLog(path, masterKey, testSalt);

    const e0 = log.append({
      event: "request_created",
      requestId: "req-1",
      toolName: "tool",
      status: "pending",
    });
    const e1 = log.append({
      event: "decision_made",
      requestId: "req-1",
      toolName: "tool",
      status: "approved",
      decision: "approved",
      resolvedBy: "+15551234567",
    });

    expect(e1.seq).toBe(1);
    expect(e1.previousHash).toBe(e0.entryHash);
  });

  it("readAll decrypts and returns entries", () => {
    const path = tempPath();
    paths.push(path);
    const log = new AuditLog(path, masterKey, testSalt);

    log.append({ event: "request_created", requestId: "r1", toolName: "t1", status: "pending" });
    log.append({
      event: "decision_made",
      requestId: "r1",
      toolName: "t1",
      status: "approved",
      decision: "approved",
    });

    const entries = log.readAll();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.requestId).toBe("r1");
    expect(entries[1]!.decision).toBe("approved");
  });

  it("chain is verifiable", () => {
    const path = tempPath();
    paths.push(path);
    const log = new AuditLog(path, masterKey, testSalt);

    log.append({ event: "request_created", requestId: "r1", toolName: "t1", status: "pending" });
    log.append({
      event: "decision_made",
      requestId: "r1",
      toolName: "t1",
      status: "denied",
      decision: "denied",
    });
    log.append({ event: "request_expired", requestId: "r2", toolName: "t2", status: "expired" });

    const entries = log.readAll();
    expect(verifyChain(entries)).toBe(-1);
  });

  it("recovers state from existing file", () => {
    const path = tempPath();
    paths.push(path);

    // First instance — use same salt for both instances
    const salt = generateSalt();
    const log1 = new AuditLog(path, masterKey, salt);
    log1.append({ event: "request_created", requestId: "r1", toolName: "t1", status: "pending" });

    // Second instance (simulates restart) — must use same salt to read
    const log2 = new AuditLog(path, masterKey, salt);
    const entry = log2.append({
      event: "decision_made",
      requestId: "r1",
      toolName: "t1",
      status: "approved",
      decision: "approved",
    });

    expect(entry.seq).toBe(1);
    const all = log2.readAll();
    expect(all).toHaveLength(2);
    expect(verifyChain(all)).toBe(-1);
  });

  it("returns empty array for non-existent file", () => {
    const path = tempPath();
    paths.push(path);
    const log = new AuditLog(path, masterKey, testSalt);
    expect(log.readAll()).toEqual([]);
  });
});
