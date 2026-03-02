/**
 * Encrypted credential store for Signal protocol state.
 *
 * Persists all Signal keys, sessions, and identity data as a single
 * AES-256-GCM encrypted JSON blob on disk. Uses the existing at-rest
 * encryption from the SAG crypto module.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { encryptWithKey, decryptWithKey } from "../../crypto/at-rest.js";
import type {
  CredentialData,
  StoredPreKey,
  StoredSession,
  StoredSignedPreKey,
  StoredSenderKey,
} from "./types.js";

/** File permission mask: owner read/write only */
const FILE_MODE = 0o600;

/** Create empty credential data */
function emptyCredentialData(): CredentialData {
  return {
    identity: null,
    preKeys: [],
    signedPreKeys: [],
    sessions: [],
    senderKeys: [],
    nextPreKeyId: 1,
    nextSignedPreKeyId: 1,
    knownIdentities: {},
    lastSignedPreKeyRotation: 0,
  };
}

export class CredentialStore {
  private data: CredentialData;
  private dirty = false;

  constructor(
    private readonly storePath: string,
    private readonly encryptionKey: Buffer,
  ) {
    this.data = this.load();
  }

  /** Get the full credential data (read-only snapshot) */
  getData(): Readonly<CredentialData> {
    return this.data;
  }

  /** Get identity data */
  getIdentity() {
    return this.data.identity;
  }

  /** Set identity data */
  setIdentity(identity: CredentialData["identity"]): void {
    this.data.identity = identity;
    this.dirty = true;
  }

  // --- Pre-keys ---

  getPreKey(id: number): StoredPreKey | undefined {
    return this.data.preKeys.find((k) => k.id === id);
  }

  setPreKey(key: StoredPreKey): void {
    const idx = this.data.preKeys.findIndex((k) => k.id === key.id);
    if (idx >= 0) {
      this.data.preKeys[idx] = key;
    } else {
      this.data.preKeys.push(key);
    }
    this.dirty = true;
  }

  removePreKey(id: number): void {
    this.data.preKeys = this.data.preKeys.filter((k) => k.id !== id);
    this.dirty = true;
  }

  getAllPreKeys(): StoredPreKey[] {
    return this.data.preKeys;
  }

  getNextPreKeyId(): number {
    return this.data.nextPreKeyId;
  }

  setNextPreKeyId(id: number): void {
    this.data.nextPreKeyId = id;
    this.dirty = true;
  }

  // --- Signed pre-keys ---

  getSignedPreKey(id: number): StoredSignedPreKey | undefined {
    return this.data.signedPreKeys.find((k) => k.id === id);
  }

  setSignedPreKey(key: StoredSignedPreKey): void {
    const idx = this.data.signedPreKeys.findIndex((k) => k.id === key.id);
    if (idx >= 0) {
      this.data.signedPreKeys[idx] = key;
    } else {
      this.data.signedPreKeys.push(key);
    }
    this.dirty = true;
  }

  removeSignedPreKey(id: number): void {
    this.data.signedPreKeys = this.data.signedPreKeys.filter((k) => k.id !== id);
    this.dirty = true;
  }

  getAllSignedPreKeys(): StoredSignedPreKey[] {
    return this.data.signedPreKeys;
  }

  getNextSignedPreKeyId(): number {
    return this.data.nextSignedPreKeyId;
  }

  setNextSignedPreKeyId(id: number): void {
    this.data.nextSignedPreKeyId = id;
    this.dirty = true;
  }

  getLastSignedPreKeyRotation(): number {
    return this.data.lastSignedPreKeyRotation;
  }

  setLastSignedPreKeyRotation(timestamp: number): void {
    this.data.lastSignedPreKeyRotation = timestamp;
    this.dirty = true;
  }

  // --- Sessions ---

  getSession(address: string): StoredSession | undefined {
    return this.data.sessions.find((s) => s.address === address);
  }

  setSession(session: StoredSession): void {
    const idx = this.data.sessions.findIndex((s) => s.address === session.address);
    if (idx >= 0) {
      this.data.sessions[idx] = session;
    } else {
      this.data.sessions.push(session);
    }
    this.dirty = true;
  }

  removeSession(address: string): void {
    this.data.sessions = this.data.sessions.filter((s) => s.address !== address);
    this.dirty = true;
  }

  getAllSessions(): StoredSession[] {
    return this.data.sessions;
  }

  // --- Sender keys ---

  getSenderKey(key: string): StoredSenderKey | undefined {
    return this.data.senderKeys.find((s) => s.key === key);
  }

  setSenderKey(senderKey: StoredSenderKey): void {
    const idx = this.data.senderKeys.findIndex((s) => s.key === senderKey.key);
    if (idx >= 0) {
      this.data.senderKeys[idx] = senderKey;
    } else {
      this.data.senderKeys.push(senderKey);
    }
    this.dirty = true;
  }

  // --- Known identities (TOFU) ---

  getKnownIdentity(aci: string): string | undefined {
    return this.data.knownIdentities[aci];
  }

  setKnownIdentity(aci: string, publicKey: string): void {
    this.data.knownIdentities[aci] = publicKey;
    this.dirty = true;
  }

  // --- Persistence ---

  /** Flush dirty data to disk */
  save(): void {
    if (!this.dirty) return;

    const dir = dirname(this.storePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }

    const json = JSON.stringify(this.data);
    const encrypted = encryptWithKey(json, this.encryptionKey);
    writeFileSync(this.storePath, encrypted, { mode: FILE_MODE });

    // Enforce permissions even if file already existed
    try {
      chmodSync(this.storePath, FILE_MODE);
    } catch {
      // Best-effort on platforms that don't support chmod
    }

    this.dirty = false;
  }

  /** Check if store has unsaved changes */
  isDirty(): boolean {
    return this.dirty;
  }

  private load(): CredentialData {
    if (!existsSync(this.storePath)) {
      return emptyCredentialData();
    }

    // Fail loudly on decrypt/parse errors — silent reset would destroy all
    // Signal state (identity keys, sessions, pre-keys). The caller must
    // handle the error explicitly (e.g. re-enroll or provide correct key).
    const encrypted = readFileSync(this.storePath, "utf8");
    const json = decryptWithKey(encrypted, this.encryptionKey);
    return JSON.parse(json) as CredentialData;
  }
}
