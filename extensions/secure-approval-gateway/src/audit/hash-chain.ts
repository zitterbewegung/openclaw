import { createHash, timingSafeEqual } from "node:crypto";
import type { AuditEntry } from "./types.js";

/**
 * Compute the SHA-256 hash of an audit entry's content.
 * The hash covers all fields except `entryHash` itself.
 */
export function computeEntryHash(entry: Omit<AuditEntry, "entryHash">): string {
  const payload = JSON.stringify({
    seq: entry.seq,
    timestamp: entry.timestamp,
    previousHash: entry.previousHash,
    event: entry.event,
    requestId: entry.requestId,
    toolName: entry.toolName,
    status: entry.status,
    decision: entry.decision,
    resolvedBy: entry.resolvedBy,
    params: entry.params,
  });
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Constant-time comparison of two hex-encoded hashes.
 * H-3 fix: Prevents timing side-channel during chain verification.
 */
function safeHashEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verify the integrity of a chain of audit entries.
 * Returns the index of the first invalid entry, or -1 if all valid.
 */
export function verifyChain(entries: AuditEntry[]): number {
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;

    // Verify hash chain linkage
    if (i === 0) {
      if (entry.previousHash !== "") {
        return i;
      }
    } else {
      if (!safeHashEqual(entry.previousHash, entries[i - 1]!.entryHash)) {
        return i;
      }
    }

    // Verify sequence
    if (entry.seq !== i) {
      return i;
    }

    // Verify entry hash (constant-time comparison)
    const { entryHash: _, ...rest } = entry;
    const recomputed = computeEntryHash(rest);
    if (!safeHashEqual(recomputed, entry.entryHash)) {
      return i;
    }
  }
  return -1;
}
