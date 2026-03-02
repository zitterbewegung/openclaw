import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { decryptWithKey, deriveKey, encryptWithKey, generateSalt } from "../crypto/at-rest.js";
import { computeEntryHash } from "./hash-chain.js";
import type { AuditEntry } from "./types.js";

/**
 * H-2 fix: Derive the encryption key once at construction rather than
 * running scrypt per record. A single salt is used for the key derivation;
 * each record still gets a unique random IV via encryptWithKey.
 */
export class AuditLog {
  private readonly filePath: string;
  private readonly derivedKey: Buffer;
  private seq = 0;
  private lastHash = "";

  constructor(filePath: string, masterKey: string, keySalt?: Buffer) {
    this.filePath = filePath;
    const salt = keySalt ?? generateSalt();
    this.derivedKey = deriveKey(masterKey, salt);

    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    // Recover seq and lastHash from existing log
    if (existsSync(filePath)) {
      const entries = this.readAll();
      if (entries.length > 0) {
        const last = entries[entries.length - 1]!;
        this.seq = last.seq + 1;
        this.lastHash = last.entryHash;
      }
    }
  }

  append(
    partial: Omit<AuditEntry, "seq" | "timestamp" | "previousHash" | "entryHash">,
  ): AuditEntry {
    const base = {
      seq: this.seq,
      timestamp: new Date().toISOString(),
      previousHash: this.lastHash,
      ...partial,
    };
    const entryHash = computeEntryHash(base);
    const entry: AuditEntry = { ...base, entryHash };

    const line = encryptWithKey(JSON.stringify(entry), this.derivedKey);
    appendFileSync(this.filePath, line + "\n", "utf8");

    this.seq++;
    this.lastHash = entryHash;
    return entry;
  }

  readAll(): AuditEntry[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    const content = readFileSync(this.filePath, "utf8").trim();
    if (!content) {
      return [];
    }
    const lines = content.split("\n");
    const entries: AuditEntry[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const json = decryptWithKey(line.trim(), this.derivedKey);
      entries.push(JSON.parse(json) as AuditEntry);
    }
    return entries;
  }
}
