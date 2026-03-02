import type { ApprovalDecision, ApprovalRequest, ApprovalStatus } from "./types.js";

type TransitionResult = { ok: true; newStatus: ApprovalStatus } | { ok: false; reason: string };

const VALID_TRANSITIONS: Record<ApprovalStatus, ApprovalStatus[]> = {
  pending: ["approved", "denied", "expired"],
  approved: [],
  denied: [],
  expired: [],
};

export function canTransition(from: ApprovalStatus, to: ApprovalStatus): boolean {
  return VALID_TRANSITIONS[from].includes(to);
}

export function transitionToDecision(
  request: ApprovalRequest,
  decision: ApprovalDecision,
  resolvedBy: string,
  now: number,
): TransitionResult {
  if (request.status !== "pending") {
    return { ok: false, reason: `Request ${request.id} is already ${request.status}` };
  }
  if (now > request.expiresAt) {
    return { ok: false, reason: `Request ${request.id} has expired` };
  }
  return { ok: true, newStatus: decision };
}

export function transitionToExpired(request: ApprovalRequest, now: number): TransitionResult {
  if (request.status !== "pending") {
    return { ok: false, reason: `Request ${request.id} is already ${request.status}` };
  }
  if (now <= request.expiresAt) {
    return { ok: false, reason: `Request ${request.id} has not yet expired` };
  }
  return { ok: true, newStatus: "expired" };
}

export function isTerminal(status: ApprovalStatus): boolean {
  return status !== "pending";
}
