export type ApprovalStatus = "pending" | "approved" | "denied" | "expired";

export type ApprovalRequest = {
  id: string;
  toolName: string;
  params: Record<string, unknown>;
  /** HMAC-SHA256 hash of the OTC — never store plaintext */
  otcHash: string;
  /** Per-request random salt for OTC HMAC */
  otcSalt: string;
  status: ApprovalStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  resolvedBy?: string;
  /** Whether VoIP escalation was triggered */
  escalated: boolean;
};

export type ApprovalDecision = "approved" | "denied";

export type ApprovalResult = {
  decision: ApprovalDecision;
  requestId: string;
  resolvedBy: string;
  resolvedAt: number;
};

export type ApprovalGatewayConfig = {
  enabled: boolean;
  signal: {
    baseUrl: string;
    account: string;
    approverNumber: string;
    /** Transport backend: "signal-cli" (default) or "libsignal" (direct) */
    transport: "signal-cli" | "libsignal";
    /** Libsignal-specific configuration (when transport is "libsignal") */
    libsignal?: {
      storePath: string;
      environment: "production" | "staging";
    };
  };
  highRiskTools: string[];
  requestExpiryMs: number;
  voipEscalation: {
    enabled: boolean;
    escalateAfterMs: number;
    toNumber?: string;
    /** Enable interactive voice approval (speak request, listen for decision) */
    interactive?: boolean;
    /** Max retries on unclear speech (default: 3) */
    maxRetries?: number;
    /** Per-turn listen timeout in ms (default: 15000) */
    listenTimeoutMs?: number;
    /** Overall call timeout in ms (default: 120000) */
    callTimeoutMs?: number;
  };
  rateLimiting: {
    maxPendingRequests: number;
    maxRequestsPerMinute: number;
    cooldownAfterDenyMs: number;
  };
  encryption: {
    keySource: "env" | "file" | "keychain";
    keyEnvVar: string;
    keyFilePath?: string;
  };
  allowedApproverNumbers: string[];
  redactParams: boolean;
  audit: {
    logDir: string;
  };
};
