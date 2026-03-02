import type { EscalationTransport } from "./types.js";

type GatewayMethodCaller = (
  method: string,
  params: Record<string, unknown>,
) => Promise<{ ok: boolean; error?: string }>;

/**
 * VoIP escalation transport that delegates to the voice-call plugin
 * via the `voicecall.initiate` gateway method.
 *
 * The voice call is notification-only — the final approval decision
 * must still come through Signal.
 */
export function createVoipEscalation(callGateway: GatewayMethodCaller): EscalationTransport {
  return {
    async escalate(params) {
      const message = [
        "Urgent approval required.",
        `Tool: ${params.toolName}`,
        `Request ID: ${params.requestId}`,
        "Please check Signal to approve or deny.",
      ].join(" ");

      try {
        const result = await callGateway("voicecall.initiate", {
          to: params.toNumber,
          message,
          mode: "notify",
        });
        return result.ok;
      } catch {
        return false;
      }
    },
  };
}
