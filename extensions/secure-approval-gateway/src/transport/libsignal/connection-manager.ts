/**
 * WebSocket connection lifecycle manager for Signal.
 *
 * Manages the authenticated chat connection to Signal servers, including:
 * - Connection establishment and teardown
 * - Automatic reconnection with exponential backoff
 * - Heartbeat/keepalive
 * - Connection state tracking
 *
 * In production, wraps libsignal's AuthenticatedChatConnection.
 * For testing, accepts a mock connection factory.
 */

import type { ConnectionState, SignalEnvironment, IncomingSignalMessage } from "./types.js";

/** Connection event listener */
export type ConnectionListener = {
  onMessage?: (message: IncomingSignalMessage) => void;
  onConnected?: () => void;
  onDisconnected?: (reason?: string) => void;
  onReconnecting?: (attempt: number) => void;
};

/** Connection configuration */
export type ConnectionConfig = {
  environment: SignalEnvironment;
  /** Heartbeat interval in ms (default: 30000) */
  heartbeatIntervalMs?: number;
  /** Max reconnection attempts before giving up (default: 10) */
  maxReconnectAttempts?: number;
  /** Base delay for reconnection backoff in ms (default: 1000) */
  reconnectBaseDelayMs?: number;
  /** Maximum reconnection delay in ms (default: 60000) */
  reconnectMaxDelayMs?: number;
};

/** Credentials needed to authenticate the connection */
export type ConnectionCredentials = {
  aci: string;
  deviceId: number;
  password: string;
};

/** Abstract connection interface (mockable for testing) */
export type ChatConnection = {
  send(data: Uint8Array): Promise<void>;
  disconnect(): void;
  isConnected(): boolean;
};

/** Factory for creating chat connections */
export type ChatConnectionFactory = (
  credentials: ConnectionCredentials,
  config: ConnectionConfig,
  onMessage: (data: Uint8Array) => void,
  onClose: (reason?: string) => void,
) => Promise<ChatConnection>;

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_MAX_RECONNECT = 10;
const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 60_000;

export class ConnectionManager {
  private state: ConnectionState = "disconnected";
  private connection: ChatConnection | null = null;
  private reconnectAttempts = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalDisconnect = false;
  private readonly listeners: ConnectionListener[] = [];

  private readonly config: Required<ConnectionConfig>;

  constructor(
    private readonly connectionFactory: ChatConnectionFactory,
    private readonly credentials: ConnectionCredentials,
    config: ConnectionConfig,
  ) {
    this.config = {
      environment: config.environment,
      heartbeatIntervalMs: config.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS,
      maxReconnectAttempts: config.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT,
      reconnectBaseDelayMs: config.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS,
      reconnectMaxDelayMs: config.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS,
    };
  }

  /** Get current connection state */
  getState(): ConnectionState {
    return this.state;
  }

  /** Register a connection event listener */
  addListener(listener: ConnectionListener): void {
    this.listeners.push(listener);
  }

  /** Remove a listener */
  removeListener(listener: ConnectionListener): void {
    const idx = this.listeners.indexOf(listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  /**
   * Connect to Signal servers.
   * Establishes an authenticated WebSocket connection and starts heartbeat.
   */
  async connect(): Promise<void> {
    if (this.state === "connected" || this.state === "connecting") {
      return;
    }

    this.intentionalDisconnect = false;
    this.setState("connecting");

    try {
      this.connection = await this.connectionFactory(
        this.credentials,
        this.config,
        (data) => this.handleIncomingData(data),
        (reason) => this.handleDisconnect(reason),
      );

      this.reconnectAttempts = 0;
      this.setState("connected");
      this.startHeartbeat();

      for (const l of this.listeners) l.onConnected?.();
    } catch (err) {
      this.setState("disconnected");
      throw err;
    }
  }

  /**
   * Disconnect from Signal servers.
   * Stops heartbeat and reconnection attempts.
   */
  disconnect(): void {
    this.intentionalDisconnect = true;
    this.stopHeartbeat();
    this.cancelReconnect();

    if (this.connection) {
      this.connection.disconnect();
      this.connection = null;
    }

    this.setState("disconnected");
    for (const l of this.listeners) l.onDisconnected?.("intentional");
  }

  /**
   * Send a protobuf-encoded message via the connection.
   */
  async send(data: Uint8Array): Promise<void> {
    if (!this.connection?.isConnected()) {
      throw new Error("Not connected to Signal");
    }
    await this.connection.send(data);
  }

  /** Check if currently connected */
  isConnected(): boolean {
    return this.state === "connected" && (this.connection?.isConnected() ?? false);
  }

  private setState(state: ConnectionState): void {
    this.state = state;
  }

  private handleIncomingData(data: Uint8Array): void {
    // Subclasses or transport layer will decode protobuf
    // For now, emit raw data as-is for the transport to handle
    // The message decoding happens in libsignal-transport.ts
    void data;
  }

  private handleDisconnect(reason?: string): void {
    // Guard against reentrancy (heartbeat + onClose can race)
    if (this.state === "disconnected" || this.state === "failed" || this.state === "reconnecting") {
      return;
    }

    this.connection = null;
    this.stopHeartbeat();

    if (this.intentionalDisconnect) {
      this.setState("disconnected");
      return;
    }

    for (const l of this.listeners) l.onDisconnected?.(reason);
    this.attemptReconnect();
  }

  private attemptReconnect(): void {
    if (this.intentionalDisconnect) return;
    if (this.reconnectAttempts >= this.config.maxReconnectAttempts) {
      this.setState("failed");
      return;
    }

    this.reconnectAttempts++;
    this.setState("reconnecting");

    for (const l of this.listeners) l.onReconnecting?.(this.reconnectAttempts);

    const delay = Math.min(
      this.config.reconnectBaseDelayMs * 2 ** (this.reconnectAttempts - 1),
      this.config.reconnectMaxDelayMs,
    );
    // Add 20% jitter
    const jitter = delay * 0.2 * Math.random();

    this.reconnectTimer = setTimeout(async () => {
      if (this.intentionalDisconnect) return;

      try {
        await this.connect();
      } catch {
        this.attemptReconnect();
      }
    }, delay + jitter);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.connection?.isConnected()) {
        this.stopHeartbeat();
        this.handleDisconnect("heartbeat_failed");
        return;
      }
      // libsignal handles keepalive internally via the chat connection,
      // but we verify the connection is still alive here
    }, this.config.heartbeatIntervalMs);

    // Don't prevent process exit
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
