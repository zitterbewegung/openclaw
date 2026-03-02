/**
 * Type definitions for the libsignal transport layer.
 *
 * These types model the Signal protocol state required for a minimal
 * client: registration, identity keys, sessions, and connection lifecycle.
 */

/** Registration flow states */
export type RegistrationState =
  | "unregistered"
  | "awaiting_verification"
  | "verified"
  | "registered";

/** Persisted identity data for the local Signal account */
export type SignalIdentityData = {
  /** Account Identifier (UUID) assigned by the server */
  aci: string;
  /** Phone number in E.164 format */
  phoneNumber: string;
  /** Device ID (typically 1 for primary) */
  deviceId: number;
  /** Base64-encoded identity key pair (public + private) */
  identityKeyPair: string;
  /** Registration ID (u32 random) */
  registrationId: number;
  /** Server-assigned password/auth token */
  password: string;
  /** Registration state */
  registrationState: RegistrationState;
};

/** Pre-key record for storage */
export type StoredPreKey = {
  id: number;
  /** Base64-encoded serialized key pair */
  keyPair: string;
};

/** Signed pre-key record for storage */
export type StoredSignedPreKey = {
  id: number;
  /** Base64-encoded serialized key pair */
  keyPair: string;
  /** Base64-encoded signature */
  signature: string;
  /** Timestamp of creation */
  createdAt: number;
};

/** Session record for storage */
export type StoredSession = {
  /** Recipient ACI + device ID as "aci.deviceId" */
  address: string;
  /** Base64-encoded serialized session record */
  record: string;
};

/** Sender key record for storage */
export type StoredSenderKey = {
  /** Distribution ID + address key */
  key: string;
  /** Base64-encoded serialized sender key record */
  record: string;
};

/** Connection lifecycle states */
export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed";

/** Signal server environment */
export type SignalEnvironment = "production" | "staging";

/** Full credential store data (encrypted on disk) */
export type CredentialData = {
  identity: SignalIdentityData | null;
  preKeys: StoredPreKey[];
  signedPreKeys: StoredSignedPreKey[];
  sessions: StoredSession[];
  senderKeys: StoredSenderKey[];
  /** Next pre-key ID to generate */
  nextPreKeyId: number;
  /** Next signed pre-key ID */
  nextSignedPreKeyId: number;
  /** Known identity keys for remote contacts (ACI → base64 public key) */
  knownIdentities: Record<string, string>;
  /** Timestamp of last signed pre-key rotation */
  lastSignedPreKeyRotation: number;
};

/** Configuration for the libsignal transport */
export type LibsignalTransportConfig = {
  /** Path to the encrypted credential store */
  storePath: string;
  /** Signal server environment */
  environment: SignalEnvironment;
  /** Account phone number (E.164) */
  phoneNumber: string;
  /** Approver's phone number (E.164) */
  approverNumber: string;
};

/** Incoming decrypted message from Signal */
export type IncomingSignalMessage = {
  /** Sender ACI (UUID) */
  senderAci: string;
  /** Sender phone number (if resolved) */
  senderNumber?: string;
  /** Message body text */
  body: string;
  /** Server timestamp */
  timestamp: number;
};

/** Chat service listener events */
export type ChatServiceEvent =
  | { type: "message"; message: IncomingSignalMessage }
  | { type: "connected" }
  | { type: "disconnected"; reason?: string };
