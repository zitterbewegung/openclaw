/**
 * Transport factory for the Secure Approval Gateway.
 *
 * Creates a UnifiedTransport that wraps either the signal-cli transport
 * (existing, default) or the libsignal direct transport (opt-in).
 *
 * Migration path: both transports coexist behind the same interface.
 * - Default: signal.transport: "signal-cli" (zero breaking changes)
 * - Opt-in: signal.transport: "libsignal" (new direct transport)
 */

import { MonitorService } from "../monitor-service.js";
import { createLibsignalTransport } from "./libsignal/libsignal-transport.js";
import { createSignalTransport } from "./signal-cli-transport.js";
import type { ApprovalTransport, SignalReply } from "./types.js";

export type ReplyHandler = (reply: SignalReply) => void;

export type TransportType = "signal-cli" | "libsignal";

/** Unified transport interface wrapping either signal-cli or libsignal */
export type UnifiedTransport = {
  transport: ApprovalTransport;
  startListening(): Promise<void>;
  stopListening(): void;
  onReply(handler: ReplyHandler): void;
};

/** Signal transport configuration (extended) */
export type TransportConfig = {
  /** Which transport backend to use */
  transport: TransportType;
  /** Signal CLI config (for signal-cli transport) */
  baseUrl: string;
  account: string;
  approverNumber: string;
  /** Libsignal config (for libsignal transport) */
  libsignal?: {
    storePath: string;
    environment: "production" | "staging";
  };
};

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/**
 * Create a unified transport based on configuration.
 *
 * @param config Transport configuration
 * @param masterKey Encryption master key (used by libsignal for credential store)
 * @param logger Logger instance
 * @returns UnifiedTransport wrapping the selected backend
 */
export function createTransport(
  config: TransportConfig,
  masterKey: string,
  logger: Logger,
): UnifiedTransport {
  if (config.transport === "libsignal") {
    return createLibsignalUnifiedTransport(config, masterKey, logger);
  }
  return createSignalCliUnifiedTransport(config, logger);
}

function createSignalCliUnifiedTransport(
  config: TransportConfig,
  logger: Logger,
): UnifiedTransport {
  const transport = createSignalTransport({
    baseUrl: config.baseUrl,
    account: config.account,
    approverNumber: config.approverNumber,
  });

  const monitor = new MonitorService({
    baseUrl: config.baseUrl,
    account: config.account,
  });

  return {
    transport,
    async startListening() {
      await monitor.start();
      logger.info("[sag] Signal CLI monitor started");
    },
    stopListening() {
      monitor.stop();
    },
    onReply(handler) {
      monitor.onReply(handler);
    },
  };
}

function createLibsignalUnifiedTransport(
  config: TransportConfig,
  masterKey: string,
  logger: Logger,
): UnifiedTransport {
  const libsignalConfig = config.libsignal ?? {
    storePath: "~/.openclaw/secure-approval-gateway/signal-store.enc",
    environment: "production" as const,
  };

  const lt = createLibsignalTransport(
    {
      storePath: libsignalConfig.storePath,
      environment: libsignalConfig.environment,
      phoneNumber: config.account,
      approverNumber: config.approverNumber,
    },
    masterKey,
    logger,
  );

  return {
    transport: lt.transport,
    async startListening() {
      await lt.startListening();
    },
    stopListening() {
      lt.stopListening();
    },
    onReply(handler) {
      lt.onReply(handler);
    },
  };
}
