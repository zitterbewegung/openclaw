import type { ApprovalDecision, ApprovalStatus } from "../types.js";

export type AuditEntry = {
  /** Monotonic sequence number */
  seq: number;
  /** ISO 8601 timestamp */
  timestamp: string;
  /** SHA-256 hash of previous entry (empty string for first entry) */
  previousHash: string;
  /** SHA-256 hash of this entry's content */
  entryHash: string;
  /** Event type */
  event: "request_created" | "decision_made" | "request_expired" | "escalation_triggered";
  /** Approval request ID */
  requestId: string;
  /** Tool that triggered the request */
  toolName: string;
  /** Final status at time of audit */
  status: ApprovalStatus;
  /** Decision if applicable */
  decision?: ApprovalDecision;
  /** Who resolved it */
  resolvedBy?: string;
  /** Redacted or full params depending on config */
  params?: Record<string, unknown>;
};
