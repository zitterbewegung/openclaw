/**
 * Signal protocol store implementations backed by CredentialStore.
 *
 * Implements the four protocol stores required by libsignal for
 * session management: IdentityKeyStore, PreKeyStore, SignedPreKeyStore,
 * SessionStore, and SenderKeyStore.
 *
 * These are adapter classes that bridge the libsignal-client store
 * interfaces to our encrypted CredentialStore persistence layer.
 */

import type { CredentialStore } from "./credential-store.js";

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
};

/**
 * Identity key store implementing TOFU (trust-on-first-use).
 *
 * Accepts the first identity key seen for a contact and logs changes.
 * This matches Signal's default behavior for new contacts.
 */
export class IdentityKeyStoreImpl {
  constructor(
    private readonly store: CredentialStore,
    private readonly logger?: Logger,
  ) {}

  /** Get the local identity key pair (base64) */
  getIdentityKeyPair(): string | null {
    return this.store.getIdentity()?.identityKeyPair ?? null;
  }

  /** Get the local registration ID */
  getLocalRegistrationId(): number | null {
    return this.store.getIdentity()?.registrationId ?? null;
  }

  /**
   * Save or verify an identity key for a remote contact.
   * Returns true if the key is trusted (TOFU: first seen or unchanged).
   */
  saveIdentity(aci: string, publicKey: string): boolean {
    const existing = this.store.getKnownIdentity(aci);

    if (!existing) {
      // First contact — trust on first use
      this.store.setKnownIdentity(aci, publicKey);
      this.logger?.info(`[libsignal] TOFU: trusted new identity for ${aci}`);
      return true;
    }

    if (existing === publicKey) {
      return true; // unchanged
    }

    // Identity key changed — reject to prevent MITM.
    // Operator must re-enroll the approver to continue.
    this.logger?.warn(`[libsignal] SECURITY: Identity key changed for ${aci}. Rejecting session.`);
    return false;
  }

  /** Check if we have a stored identity for a contact */
  isTrustedIdentity(aci: string, publicKey: string): boolean {
    const existing = this.store.getKnownIdentity(aci);
    if (!existing) {
      return true; // TOFU: trust new contacts
    }
    return existing === publicKey;
  }

  /** Get stored identity key for a contact */
  getIdentity(aci: string): string | undefined {
    return this.store.getKnownIdentity(aci);
  }
}

/**
 * Pre-key store backed by CredentialStore.
 */
export class PreKeyStoreImpl {
  constructor(private readonly store: CredentialStore) {}

  getPreKey(id: number): string | undefined {
    return this.store.getPreKey(id)?.keyPair;
  }

  savePreKey(id: number, keyPair: string): void {
    this.store.setPreKey({ id, keyPair });
  }

  removePreKey(id: number): void {
    this.store.removePreKey(id);
  }
}

/**
 * Signed pre-key store backed by CredentialStore.
 */
export class SignedPreKeyStoreImpl {
  constructor(private readonly store: CredentialStore) {}

  getSignedPreKey(id: number): { keyPair: string; signature: string } | undefined {
    const key = this.store.getSignedPreKey(id);
    if (!key) return undefined;
    return { keyPair: key.keyPair, signature: key.signature };
  }

  saveSignedPreKey(id: number, keyPair: string, signature: string): void {
    this.store.setSignedPreKey({
      id,
      keyPair,
      signature,
      createdAt: Date.now(),
    });
  }

  removeSignedPreKey(id: number): void {
    this.store.removeSignedPreKey(id);
  }
}

/**
 * Session store backed by CredentialStore.
 */
export class SessionStoreImpl {
  constructor(private readonly store: CredentialStore) {}

  /** Get serialized session record for an address ("aci.deviceId") */
  getSession(address: string): string | undefined {
    return this.store.getSession(address)?.record;
  }

  /** Save a serialized session record */
  saveSession(address: string, record: string): void {
    this.store.setSession({ address, record });
  }

  /** Remove a session */
  removeSession(address: string): void {
    this.store.removeSession(address);
  }

  /** Check if a session exists */
  hasSession(address: string): boolean {
    return this.store.getSession(address) !== undefined;
  }

  /** Get all sessions for a given ACI (any device) */
  getSessionsForAci(aci: string): Array<{ address: string; record: string }> {
    return this.store.getAllSessions().filter((s) => s.address.startsWith(`${aci}.`));
  }
}

/**
 * Sender key store backed by CredentialStore.
 */
export class SenderKeyStoreImpl {
  constructor(private readonly store: CredentialStore) {}

  getSenderKey(distributionId: string, address: string): string | undefined {
    const key = `${distributionId}::${address}`;
    return this.store.getSenderKey(key)?.record;
  }

  saveSenderKey(distributionId: string, address: string, record: string): void {
    const key = `${distributionId}::${address}`;
    this.store.setSenderKey({ key, record });
  }
}

/**
 * Container for all protocol stores, backed by a single CredentialStore.
 */
export class ProtocolStores {
  readonly identity: IdentityKeyStoreImpl;
  readonly preKey: PreKeyStoreImpl;
  readonly signedPreKey: SignedPreKeyStoreImpl;
  readonly session: SessionStoreImpl;
  readonly senderKey: SenderKeyStoreImpl;

  constructor(
    private readonly credentialStore: CredentialStore,
    logger?: Logger,
  ) {
    this.identity = new IdentityKeyStoreImpl(credentialStore, logger);
    this.preKey = new PreKeyStoreImpl(credentialStore);
    this.signedPreKey = new SignedPreKeyStoreImpl(credentialStore);
    this.session = new SessionStoreImpl(credentialStore);
    this.senderKey = new SenderKeyStoreImpl(credentialStore);
  }

  /** Flush all changes to disk */
  save(): void {
    this.credentialStore.save();
  }
}
