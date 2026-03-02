/**
 * Session manager for Signal protocol key lifecycle.
 *
 * Responsibilities:
 * - Signed pre-key rotation (every 48 hours)
 * - One-time pre-key replenishment when supply is low
 * - Session establishment with remote contacts
 * - ACI resolution for phone numbers
 */

import type { CredentialStore } from "./credential-store.js";
import type { ProtocolStores } from "./protocol-stores.js";

/** 48 hours in milliseconds */
const SIGNED_PRE_KEY_ROTATION_INTERVAL_MS = 48 * 60 * 60 * 1000;

/** Minimum one-time pre-keys before replenishment */
const MIN_PRE_KEYS = 10;

/** Number of pre-keys to generate per batch */
const PRE_KEY_BATCH_SIZE = 100;

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/** Key upload function (abstracted for testing) */
export type KeyUploader = {
  uploadPreKeys(preKeys: Array<{ id: number; keyPair: string }>): Promise<void>;
  uploadSignedPreKey(signedPreKey: {
    id: number;
    keyPair: string;
    signature: string;
  }): Promise<void>;
};

/** ACI resolver — maps phone numbers to Signal UUIDs */
export type AciResolver = {
  resolve(phoneNumber: string): Promise<string | null>;
};

export class SessionManager {
  private rotationTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly credentialStore: CredentialStore,
    private readonly protocolStores: ProtocolStores,
    private readonly logger: Logger,
    private readonly keyUploader?: KeyUploader,
    private readonly aciResolver?: AciResolver,
  ) {}

  /**
   * Start periodic key maintenance (rotation + replenishment).
   * Should be called after connection is established.
   */
  start(): void {
    this.stop();

    // Check immediately on start
    void this.performKeyMaintenance();

    // Then check periodically
    this.rotationTimer = setInterval(
      () => {
        void this.performKeyMaintenance();
      },
      60 * 60 * 1000,
    ); // Check every hour

    this.rotationTimer.unref?.();
  }

  /** Stop periodic key maintenance */
  stop(): void {
    if (this.rotationTimer) {
      clearInterval(this.rotationTimer);
      this.rotationTimer = null;
    }
  }

  /**
   * Perform key maintenance: rotate signed pre-key if stale,
   * replenish one-time pre-keys if low.
   */
  async performKeyMaintenance(): Promise<void> {
    try {
      await this.rotateSignedPreKeyIfNeeded();
      await this.replenishPreKeysIfNeeded();
    } catch (err) {
      this.logger.error(
        `[libsignal] Key maintenance failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Rotate signed pre-key if older than 48 hours.
   */
  async rotateSignedPreKeyIfNeeded(): Promise<boolean> {
    const lastRotation = this.credentialStore.getLastSignedPreKeyRotation();
    const elapsed = Date.now() - lastRotation;

    if (elapsed < SIGNED_PRE_KEY_ROTATION_INTERVAL_MS) {
      return false; // Not yet due
    }

    const id = this.credentialStore.getNextSignedPreKeyId();
    const keyPair = generatePlaceholderKeyPair();
    const signature = generatePlaceholderSignature();

    this.protocolStores.signedPreKey.saveSignedPreKey(id, keyPair, signature);
    this.credentialStore.setNextSignedPreKeyId(id + 1);
    this.credentialStore.setLastSignedPreKeyRotation(Date.now());

    // Upload to server if uploader available
    if (this.keyUploader) {
      await this.keyUploader.uploadSignedPreKey({ id, keyPair, signature });
    }

    this.credentialStore.save();

    // Clean up old signed pre-keys (keep last 3)
    this.pruneOldSignedPreKeys(3);

    this.logger.info(`[libsignal] Rotated signed pre-key to ID ${id}`);
    return true;
  }

  /**
   * Replenish one-time pre-keys if supply is low.
   */
  async replenishPreKeysIfNeeded(): Promise<boolean> {
    const currentCount = this.credentialStore.getAllPreKeys().length;

    if (currentCount >= MIN_PRE_KEYS) {
      return false; // Enough keys
    }

    const startId = this.credentialStore.getNextPreKeyId();
    const newKeys: Array<{ id: number; keyPair: string }> = [];

    for (let i = 0; i < PRE_KEY_BATCH_SIZE; i++) {
      const keyPair = generatePlaceholderKeyPair();
      this.credentialStore.setPreKey({ id: startId + i, keyPair });
      newKeys.push({ id: startId + i, keyPair });
    }

    this.credentialStore.setNextPreKeyId(startId + PRE_KEY_BATCH_SIZE);

    // Upload to server if uploader available
    if (this.keyUploader) {
      await this.keyUploader.uploadPreKeys(newKeys);
    }

    this.credentialStore.save();

    this.logger.info(
      `[libsignal] Replenished ${PRE_KEY_BATCH_SIZE} pre-keys (was ${currentCount}, now ${currentCount + PRE_KEY_BATCH_SIZE})`,
    );
    return true;
  }

  /**
   * Resolve a phone number to an ACI (UUID).
   */
  async resolveAci(phoneNumber: string): Promise<string | null> {
    if (!this.aciResolver) {
      this.logger.warn("[libsignal] No ACI resolver configured");
      return null;
    }

    try {
      const aci = await this.aciResolver.resolve(phoneNumber);
      if (aci) {
        this.logger.info(`[libsignal] Resolved ${phoneNumber} → ${aci}`);
      } else {
        this.logger.warn(`[libsignal] Could not resolve ACI for ${phoneNumber}`);
      }
      return aci;
    } catch (err) {
      this.logger.error(
        `[libsignal] ACI resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * Check if a session exists with the given ACI + device.
   */
  hasSession(aci: string, deviceId: number): boolean {
    return this.protocolStores.session.hasSession(`${aci}.${deviceId}`);
  }

  /**
   * Get current key counts for monitoring.
   */
  getKeyStats(): { preKeys: number; signedPreKeys: number; sessions: number } {
    return {
      preKeys: this.credentialStore.getAllPreKeys().length,
      signedPreKeys: this.credentialStore.getAllSignedPreKeys().length,
      sessions: this.credentialStore.getAllSessions().length,
    };
  }

  private pruneOldSignedPreKeys(keepCount: number): void {
    const all = this.credentialStore.getAllSignedPreKeys();
    if (all.length <= keepCount) return;

    // Sort by creation time, keep newest
    const sorted = [...all].sort((a, b) => b.createdAt - a.createdAt);
    const toRemove = sorted.slice(keepCount);

    for (const key of toRemove) {
      this.protocolStores.signedPreKey.removeSignedPreKey(key.id);
    }
  }
}

function generatePlaceholderKeyPair(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString("base64");
}

function generatePlaceholderSignature(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString("base64");
}
