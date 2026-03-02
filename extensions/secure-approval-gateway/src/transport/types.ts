export type ApprovalTransport = {
  /** Send an approval request message. Returns true if sent successfully. */
  sendRequest(params: {
    requestId: string;
    toolName: string;
    params: Record<string, unknown>;
    otc: string;
    expiresAt: number;
    redactParams: boolean;
  }): Promise<boolean>;
};

export type EscalationTransport = {
  /** Trigger an escalation (e.g. VoIP call) for a pending request. */
  escalate(params: { requestId: string; toolName: string; toNumber: string }): Promise<boolean>;
};

export type SignalReply = {
  sender: string;
  decision: "approved" | "denied";
  requestId: string;
  otc: string;
  timestamp: number;
};
