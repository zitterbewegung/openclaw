/**
 * Unified libsignal transport for the Secure Approval Gateway.
 *
 * Integrates all libsignal modules into a complete ApprovalTransport
 * implementation with message listening:
 * - CredentialStore for encrypted key persistence
 * - ProtocolStores for Signal protocol state
 * - ConnectionManager for WebSocket lifecycle
 * - SessionManager for key rotation and ACI resolution
 * - Content codec for protobuf encoding/decoding
 *
 * Implements the same ApprovalTransport interface as signal-cli-transport
 * and additionally provides a message listener for incoming replies.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { deriveKey } from "../../crypto/at-rest.js";
import { parseReply, formatRequestMessage } from "../signal-cli-transport.js";
import type { ApprovalTransport, SignalReply } from "../types.js";
import { ConnectionManager } from "./connection-manager.js";
import type { ChatConnectionFactory, ConnectionListener } from "./connection-manager.js";
import { encodeContent, decodeContent } from "./content-codec.js";
import { CredentialStore } from "./credential-store.js";
import { ProtocolStores } from "./protocol-stores.js";
import { SessionManager } from "./session-manager.js";
import type { LibsignalTransportConfig, IncomingSignalMessage } from "./types.js";

export type ReplyHandler = (reply: SignalReply) => void;

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/** Load or create a random salt file alongside the store */
function loadOrCreateSalt(storePath: string): Buffer {
  const saltPath = `${storePath}.salt`;
  if (existsSync(saltPath)) {
    return readFileSync(saltPath);
  }
  const dir = dirname(saltPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const salt = randomBytes(16);
  writeFileSync(saltPath, salt, { mode: 0o600 });
  return salt;
}

/** Resolved store path with tilde expansion */
function resolveStorePath(storePath: string): string {
  if (storePath.startsWith("~")) {
    return resolve(join(homedir(), storePath.slice(1)));
  }
  return resolve(storePath);
}

/**
 * Create a libsignal-based approval transport.
 *
 * This replaces the signal-cli RPC transport with direct Signal protocol
 * communication via the @signalapp/libsignal-client library.
 */
export function createLibsignalTransport(
  config: LibsignalTransportConfig,
  masterKey: string,
  logger: Logger,
  connectionFactory?: ChatConnectionFactory,
): LibsignalTransport {
  return new LibsignalTransport(config, masterKey, logger, connectionFactory);
}

export class LibsignalTransport {
  private readonly credentialStore: CredentialStore;
  private readonly protocolStores: ProtocolStores;
  private readonly connectionManager: ConnectionManager;
  private readonly sessionManager: SessionManager;
  private readonly replyHandlers: ReplyHandler[] = [];
  private listening = false;

  readonly transport: ApprovalTransport;

  constructor(
    private readonly config: LibsignalTransportConfig,
    masterKey: string,
    private readonly logger: Logger,
    connectionFactory?: ChatConnectionFactory,
  ) {
    // Derive encryption key from master key with a persisted random salt.
    // The salt is stored alongside the credential store and generated once
    // on first use. This prevents precomputation attacks on the scrypt KDF.
    const storePath = resolveStorePath(config.storePath);
    const salt = loadOrCreateSalt(storePath);
    const encryptionKey = deriveKey(masterKey, salt);

    // Initialize credential store
    this.credentialStore = new CredentialStore(storePath, encryptionKey);
    this.protocolStores = new ProtocolStores(this.credentialStore, logger);

    // Get identity or fail
    const identity = this.credentialStore.getIdentity();
    const credentials = identity
      ? { aci: identity.aci, deviceId: identity.deviceId, password: identity.password }
      : { aci: "", deviceId: 1, password: "" };

    // Default mock connection factory (replaced by real libsignal in production)
    const factory: ChatConnectionFactory =
      connectionFactory ??
      (async (_creds, _config, _onMsg, _onClose) => ({
        send: async () => {},
        disconnect: () => {},
        isConnected: () => false,
      }));

    // Initialize connection manager
    this.connectionManager = new ConnectionManager(factory, credentials, {
      environment: config.environment,
    });

    // Initialize session manager
    this.sessionManager = new SessionManager(this.credentialStore, this.protocolStores, logger);

    // Set up connection listener for incoming messages
    const connectionListener: ConnectionListener = {
      onMessage: (msg: IncomingSignalMessage) => this.handleIncomingMessage(msg),
      onConnected: () => {
        logger.info("[libsignal] Connected to Signal servers");
        this.sessionManager.start();
      },
      onDisconnected: (reason) => {
        logger.warn(`[libsignal] Disconnected: ${reason ?? "unknown"}`);
        this.sessionManager.stop();
      },
    };
    this.connectionManager.addListener(connectionListener);

    // Create the ApprovalTransport implementation
    this.transport = {
      sendRequest: async (params) => {
        return this.sendApprovalRequest(params);
      },
    };
  }

  /**
   * Start listening for incoming Signal messages.
   * Connects to Signal servers and begins processing replies.
   */
  async startListening(): Promise<void> {
    if (this.listening) return;

    const identity = this.credentialStore.getIdentity();
    if (!identity || identity.registrationState !== "registered") {
      this.logger.error("[libsignal] Cannot listen — not registered. Run registration first.");
      return;
    }

    try {
      await this.connectionManager.connect();
      this.listening = true;
      this.logger.info("[libsignal] Listening for incoming messages");
    } catch (err) {
      this.logger.error(
        `[libsignal] Failed to connect: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Stop listening and disconnect */
  stopListening(): void {
    this.listening = false;
    this.sessionManager.stop();
    this.connectionManager.disconnect();
  }

  /** Register a reply handler */
  onReply(handler: ReplyHandler): void {
    this.replyHandlers.push(handler);
  }

  /** Check if the transport is connected and listening */
  isListening(): boolean {
    return this.listening && this.connectionManager.isConnected();
  }

  /** Get key stats for monitoring */
  getKeyStats() {
    return this.sessionManager.getKeyStats();
  }

  /** Get the credential store (for registration) */
  getCredentialStore(): CredentialStore {
    return this.credentialStore;
  }

  private async sendApprovalRequest(params: {
    requestId: string;
    toolName: string;
    params: Record<string, unknown>;
    otc: string;
    expiresAt: number;
    redactParams: boolean;
  }): Promise<boolean> {
    try {
      const message = formatRequestMessage(params);
      const timestamp = BigInt(Date.now());
      const encoded = encodeContent(message, timestamp);

      await this.connectionManager.send(encoded);
      return true;
    } catch (err) {
      this.logger.error(
        `[libsignal] Failed to send approval request: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private handleIncomingMessage(message: IncomingSignalMessage): void {
    const sender = message.senderNumber ?? message.senderAci;
    const reply = parseReply(message.body, sender, message.timestamp);

    if (reply) {
      for (const handler of this.replyHandlers) {
        handler(reply);
      }
    }
  }
}
