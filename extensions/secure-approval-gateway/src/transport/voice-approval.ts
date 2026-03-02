/**
 * Interactive voice approval transport for the Secure Approval Gateway.
 *
 * State machine:
 *   idle → calling → greeting → speaking_request → listening → confirming → completed/failed
 *
 * Flow:
 * 1. Initiate phone call (conversation mode)
 * 2. TTS speaks the approval request + OTC
 * 3. STT listens for spoken decision + OTC
 * 4. Parse and verify response
 * 5. Retry or complete
 */

import { formatOtcForSpeech, parseVoiceDecision } from "./voice-approval-otc.js";
import type { VoiceDecision } from "./voice-approval-otc.js";

/** Voice approval call states */
export type VoiceApprovalState =
  | "idle"
  | "calling"
  | "greeting"
  | "speaking_request"
  | "listening"
  | "confirming"
  | "completed"
  | "failed";

/** Voice approval result */
export type VoiceApprovalResult = {
  decision: "approved" | "denied";
  otc: string;
  transcript: string;
};

/** Configuration for interactive voice approval */
export type VoiceApprovalConfig = {
  /** Max retries on unclear speech (default: 3) */
  maxRetries: number;
  /** Per-turn listen timeout in ms (default: 15000) */
  listenTimeoutMs: number;
  /** Overall call timeout in ms (default: 120000) */
  callTimeoutMs: number;
};

/** Gateway call interface (abstraction over voicecall.* methods) */
export type CallGateway = {
  /** Initiate a phone call in conversation mode */
  initiate(params: {
    to: string;
    message: string;
    mode: "conversation";
  }): Promise<{ callId: string } | null>;

  /** Continue a call: speak prompt, wait for response */
  continue(params: { callId: string; prompt: string }): Promise<{ transcript: string } | null>;

  /** Speak text on the call (one-way, no waiting) */
  speak(params: { callId: string; text: string }): Promise<boolean>;

  /** End the call */
  end(params: { callId: string }): Promise<void>;
};

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
};

/**
 * Interactive voice approval transport.
 *
 * Calls the approver's phone, speaks the approval request via TTS,
 * and listens for their spoken decision + OTC via STT.
 */
export class InteractiveEscalationTransport {
  private state: VoiceApprovalState = "idle";
  private callId: string | null = null;

  constructor(
    private readonly gateway: CallGateway,
    private readonly config: VoiceApprovalConfig,
    private readonly logger: Logger,
  ) {}

  /** Get current state */
  getState(): VoiceApprovalState {
    return this.state;
  }

  /**
   * Attempt interactive voice approval.
   *
   * @param toNumber Approver's phone number
   * @param requestId The approval request ID
   * @param toolName Tool requiring approval
   * @param otc One-time code for verification
   * @returns VoiceApprovalResult if decision obtained, null if failed
   */
  async attemptApproval(
    toNumber: string,
    requestId: string,
    toolName: string,
    otc: string,
  ): Promise<VoiceApprovalResult | null> {
    if (this.state !== "idle") {
      this.logger.warn("[voice-approval] Already in progress");
      return null;
    }

    const callTimeout = AbortSignal.timeout(this.config.callTimeoutMs);

    try {
      // Step 1: Initiate call
      this.setState("calling");
      const greeting = `Approval required for tool ${toolName}.`;

      const call = await this.gateway.initiate({
        to: toNumber,
        message: greeting,
        mode: "conversation",
      });

      if (!call) {
        this.logger.error("[voice-approval] Failed to initiate call");
        this.setState("failed");
        return null;
      }

      this.callId = call.callId;
      this.logger.info(`[voice-approval] Call initiated: ${call.callId}`);
      this.setState("greeting");

      // Step 2: Speak the approval request with OTC
      this.setState("speaking_request");
      const otcSpoken = formatOtcForSpeech(otc);
      const requestPrompt = [
        `Tool ${toolName} requires your approval.`,
        `Your verification code is: ${otcSpoken}.`,
        `Please say approve or deny, followed by the code.`,
      ].join(" ");

      // Step 3: Try to get decision with retries
      for (let attempt = 0; attempt < this.config.maxRetries; attempt++) {
        if (callTimeout.aborted) {
          this.logger.warn("[voice-approval] Call timeout reached");
          break;
        }

        this.setState("listening");
        const prompt =
          attempt === 0
            ? requestPrompt
            : "I didn't catch that. Please say approve or deny, followed by your verification code.";

        const response = await this.gateway.continue({
          callId: this.callId,
          prompt,
        });

        if (!response?.transcript) {
          this.logger.warn(`[voice-approval] No response on attempt ${attempt + 1}`);
          continue;
        }

        // Step 4: Parse the decision (do not log raw transcript — it contains the OTC)
        const decision = parseVoiceDecision(response.transcript);
        if (decision) {
          this.logger.info(`[voice-approval] Decision parsed: ${decision.decision}`);
          this.setState("confirming");

          // Confirm the decision
          const confirmMsg =
            decision.decision === "approved"
              ? "Approval confirmed. Thank you."
              : "Denial confirmed. Thank you.";
          await this.gateway.speak({ callId: this.callId, text: confirmMsg });

          // End call
          await this.gateway.end({ callId: this.callId });
          this.setState("completed");

          return {
            decision: decision.decision,
            otc: decision.otc,
            transcript: response.transcript,
          };
        }

        this.logger.warn(
          `[voice-approval] Could not parse decision (attempt ${attempt + 1}/${this.config.maxRetries})`,
        );
      }

      // All retries exhausted
      this.logger.error("[voice-approval] Max retries reached without valid decision");
      await this.gateway.speak({
        callId: this.callId,
        text: "Unable to process your response. Please check Signal for the approval request. Goodbye.",
      });
      await this.gateway.end({ callId: this.callId });
      this.setState("failed");
      return null;
    } catch (err) {
      this.logger.error(
        `[voice-approval] Error: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (this.callId) {
        try {
          await this.gateway.end({ callId: this.callId });
        } catch {
          // Best-effort cleanup
        }
      }
      this.setState("failed");
      return null;
    } finally {
      this.callId = null;
      // Always reset to idle so the instance is reusable
      this.state = "idle";
    }
  }

  private setState(state: VoiceApprovalState): void {
    this.logger.info(`[voice-approval] State: ${this.state} → ${state}`);
    this.state = state;
  }
}
