import { randomUUID } from "node:crypto";
import { AuditLog } from "./audit/audit-log.js";
import { generateOtc, generateOtcSalt, hashOtc, verifyOtc } from "./otc.js";
import { RateLimiter } from "./rate-limiter.js";
import { isTerminal, transitionToDecision, transitionToExpired } from "./state-machine.js";
import type { ApprovalTransport, EscalationTransport, SignalReply } from "./transport/types.js";
import type { InteractiveEscalationTransport } from "./transport/voice-approval.js";
import type { ApprovalGatewayConfig, ApprovalRequest, ApprovalResult } from "./types.js";

/** Max OTC verification attempts before auto-deny. */
const MAX_OTC_ATTEMPTS = 3;

type PendingRequest = {
  request: ApprovalRequest;
  /** Plaintext OTC — only held in memory, never persisted */
  otcPlaintext: string;
  resolve: (result: ApprovalResult | null) => void;
  expiryTimer: ReturnType<typeof setTimeout>;
  escalationTimer?: ReturnType<typeof setTimeout>;
  /** Failed OTC attempt counter (C-1 fix: brute-force protection) */
  failedAttempts: number;
};

type RequestManagerDeps = {
  config: ApprovalGatewayConfig;
  transport: ApprovalTransport;
  escalation?: EscalationTransport;
  interactiveEscalation?: InteractiveEscalationTransport;
  auditLog: AuditLog;
  logger: {
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };
};

export class RequestManager {
  private readonly config: ApprovalGatewayConfig;
  private readonly transport: ApprovalTransport;
  private readonly escalation?: EscalationTransport;
  private readonly interactiveEscalation?: InteractiveEscalationTransport;
  private readonly auditLog: AuditLog;
  private readonly logger: RequestManagerDeps["logger"];
  private readonly rateLimiter: RateLimiter;
  private readonly pending = new Map<string, PendingRequest>();

  constructor(deps: RequestManagerDeps) {
    this.config = deps.config;
    this.transport = deps.transport;
    this.escalation = deps.escalation;
    this.interactiveEscalation = deps.interactiveEscalation;
    this.auditLog = deps.auditLog;
    this.logger = deps.logger;
    this.rateLimiter = new RateLimiter(deps.config.rateLimiting);
  }

  /**
   * Create an approval request, send it via transport, and block until resolved.
   * Returns the approval result, or null if expired/failed (fail closed).
   */
  async createAndAwait(
    toolName: string,
    params: Record<string, unknown>,
  ): Promise<ApprovalResult | null> {
    const now = Date.now();
    const rateCheck = this.rateLimiter.check(now);
    if (!rateCheck.allowed) {
      this.logger.warn(`[sag] Rate limited: ${rateCheck.reason}`);
      return null;
    }

    const id = randomUUID();
    const otc = generateOtc();
    const otcSalt = generateOtcSalt();
    const otcH = hashOtc(otc, otcSalt);

    const request: ApprovalRequest = {
      id,
      toolName,
      params,
      otcHash: otcH,
      otcSalt,
      status: "pending",
      createdAt: now,
      expiresAt: now + this.config.requestExpiryMs,
      escalated: false,
    };

    this.rateLimiter.recordRequest(now);

    // Send via Signal
    const sent = await this.transport.sendRequest({
      requestId: id,
      toolName,
      params,
      otc,
      expiresAt: request.expiresAt,
      redactParams: this.config.redactParams,
    });

    if (!sent) {
      this.logger.error(`[sag] Failed to send approval request ${id} via Signal`);
      this.rateLimiter.recordResolved(true, Date.now());
      return null; // fail closed
    }

    // Audit: request created
    this.auditLog.append({
      event: "request_created",
      requestId: id,
      toolName,
      status: "pending",
      params: this.config.redactParams ? undefined : params,
    });

    this.logger.info(`[sag] Approval request ${id} sent for tool '${toolName}'`);

    return new Promise<ApprovalResult | null>((resolve) => {
      // Expiry timer
      const expiryTimer = setTimeout(() => {
        this.handleExpiry(id);
      }, this.config.requestExpiryMs);

      // VoIP escalation timer
      let escalationTimer: ReturnType<typeof setTimeout> | undefined;
      if (
        this.config.voipEscalation.enabled &&
        this.escalation &&
        this.config.voipEscalation.toNumber
      ) {
        escalationTimer = setTimeout(() => {
          this.handleEscalation(id);
        }, this.config.voipEscalation.escalateAfterMs);
      }

      this.pending.set(id, {
        request,
        otcPlaintext: otc,
        resolve,
        expiryTimer,
        escalationTimer,
        failedAttempts: 0,
      });
    });
  }

  /**
   * Handle an incoming reply from Signal.
   */
  handleReply(reply: SignalReply): void {
    const entry = this.pending.get(reply.requestId);
    if (!entry) {
      this.logger.warn(`[sag] Reply for unknown request ${reply.requestId}`);
      return;
    }

    // Anti-spoof: verify sender is in allowlist
    if (!this.config.allowedApproverNumbers.includes(reply.sender)) {
      this.logger.warn(`[sag] Reply from unauthorized sender: ${reply.sender}`);
      return;
    }

    // Anti-replay
    const otcH = hashOtc(reply.otc, entry.request.otcSalt);
    if (this.rateLimiter.isReplay(otcH)) {
      this.logger.warn(`[sag] Replay detected for request ${reply.requestId}`);
      return;
    }

    // OTC verification with attempt limiting (C-1 fix)
    if (!verifyOtc(reply.otc, entry.request.otcHash, entry.request.otcSalt)) {
      entry.failedAttempts++;
      this.logger.warn(
        `[sag] Invalid OTC for request ${reply.requestId} (attempt ${entry.failedAttempts}/${MAX_OTC_ATTEMPTS})`,
      );
      if (entry.failedAttempts >= MAX_OTC_ATTEMPTS) {
        this.logger.error(`[sag] Max OTC attempts exceeded for ${reply.requestId} — auto-denying`);
        this.handleExpiry(reply.requestId);
      }
      return;
    }

    const now = Date.now();
    const transition = transitionToDecision(entry.request, reply.decision, reply.sender, now);
    if (!transition.ok) {
      this.logger.warn(`[sag] Invalid transition for ${reply.requestId}: ${transition.reason}`);
      return;
    }

    // Mark OTC as used
    this.rateLimiter.markOtcUsed(otcH, entry.request.expiresAt);

    // Update request
    entry.request.status = reply.decision;
    entry.request.resolvedAt = now;
    entry.request.resolvedBy = reply.sender;

    // Audit: decision
    this.auditLog.append({
      event: "decision_made",
      requestId: reply.requestId,
      toolName: entry.request.toolName,
      status: reply.decision,
      decision: reply.decision,
      resolvedBy: reply.sender,
    });

    this.logger.info(`[sag] Request ${reply.requestId} ${reply.decision} by ${reply.sender}`);

    const result: ApprovalResult = {
      decision: reply.decision,
      requestId: reply.requestId,
      resolvedBy: reply.sender,
      resolvedAt: now,
    };

    this.rateLimiter.recordResolved(reply.decision === "denied", now);
    this.cleanupPending(reply.requestId);
    entry.resolve(reply.decision === "approved" ? result : null);
  }

  private handleExpiry(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry || isTerminal(entry.request.status)) return;

    const now = Date.now();

    entry.request.status = "expired";
    entry.request.resolvedAt = now;

    this.auditLog.append({
      event: "request_expired",
      requestId,
      toolName: entry.request.toolName,
      status: "expired",
    });

    this.logger.info(`[sag] Request ${requestId} expired`);
    this.rateLimiter.recordResolved(true, now);
    this.cleanupPending(requestId);
    entry.resolve(null); // fail closed
  }

  private async handleEscalation(requestId: string): Promise<void> {
    const entry = this.pending.get(requestId);
    if (!entry || isTerminal(entry.request.status)) return;

    entry.request.escalated = true;
    const toNumber = this.config.voipEscalation.toNumber;
    if (!toNumber) return;

    this.auditLog.append({
      event: "escalation_triggered",
      requestId,
      toolName: entry.request.toolName,
      status: "pending",
    });

    // Try interactive voice approval first (if enabled and available)
    if (this.config.voipEscalation.interactive && this.interactiveEscalation) {
      this.logger.info(`[sag] Attempting interactive voice approval for ${requestId}`);
      try {
        const result = await this.interactiveEscalation.attemptApproval(
          toNumber,
          requestId,
          entry.request.toolName,
          entry.otcPlaintext,
        );

        if (result) {
          // Process the voice decision as a reply
          this.handleReply({
            sender: toNumber,
            decision: result.decision,
            requestId,
            otc: result.otc,
            timestamp: Date.now(),
          });
          return;
        }
      } catch (err) {
        this.logger.warn(
          `[sag] Interactive voice approval failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // Fall through to notification-only escalation
    }

    // Fall back to notification-only VoIP escalation
    if (this.escalation) {
      this.logger.info(`[sag] Escalating request ${requestId} via VoIP notification`);
      await this.escalation.escalate({
        requestId,
        toolName: entry.request.toolName,
        toNumber,
      });
    }
  }

  private cleanupPending(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    clearTimeout(entry.expiryTimer);
    if (entry.escalationTimer) clearTimeout(entry.escalationTimer);
    this.pending.delete(requestId);
  }

  /** Get status of a specific request. */
  getRequest(requestId: string): ApprovalRequest | undefined {
    return this.pending.get(requestId)?.request;
  }

  /** List all pending requests. */
  listPending(): ApprovalRequest[] {
    return Array.from(this.pending.values()).map((e) => e.request);
  }

  /** Cleanup on shutdown — deny all pending (fail closed) with audit. */
  shutdown(): void {
    for (const [id, entry] of this.pending) {
      if (!isTerminal(entry.request.status)) {
        entry.request.status = "denied";
        entry.request.resolvedAt = Date.now();

        // M-4 fix: audit shutdown denials
        this.auditLog.append({
          event: "decision_made",
          requestId: id,
          toolName: entry.request.toolName,
          status: "denied",
          decision: "denied",
          resolvedBy: "system:shutdown",
        });

        this.rateLimiter.recordResolved(true, Date.now());
        entry.resolve(null);
      }
      clearTimeout(entry.expiryTimer);
      if (entry.escalationTimer) clearTimeout(entry.escalationTimer);
    }
    this.pending.clear();
    this.rateLimiter.purgeExpiredOtcs(Date.now());
  }
}
