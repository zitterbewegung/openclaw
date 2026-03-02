import { z } from "zod";
import type { ApprovalGatewayConfig } from "./types.js";

const e164 = z.string().regex(/^\+[1-9]\d{1,14}$/);

export const ApprovalGatewayConfigSchema = z.object({
  enabled: z.boolean().default(false),
  signal: z
    .object({
      baseUrl: z.string().default("http://127.0.0.1:8080"),
      account: e164,
      approverNumber: e164,
      transport: z.enum(["signal-cli", "libsignal"]).default("signal-cli"),
      libsignal: z
        .object({
          storePath: z.string().default("~/.openclaw/secure-approval-gateway/signal-store.enc"),
          environment: z.enum(["production", "staging"]).default("production"),
        })
        .optional(),
    })
    .default({
      baseUrl: "http://127.0.0.1:8080",
      account: "",
      approverNumber: "",
      transport: "signal-cli",
    }),
  highRiskTools: z.array(z.string()).default([]),
  requestExpiryMs: z.number().int().min(10_000).max(600_000).default(120_000),
  voipEscalation: z
    .object({
      enabled: z.boolean().default(false),
      escalateAfterMs: z.number().int().min(5_000).default(30_000),
      toNumber: e164.optional(),
      interactive: z.boolean().default(false),
      maxRetries: z.number().int().min(1).max(10).default(3),
      listenTimeoutMs: z.number().int().min(5_000).max(60_000).default(15_000),
      callTimeoutMs: z.number().int().min(30_000).max(600_000).default(120_000),
    })
    .default({
      enabled: false,
      escalateAfterMs: 30_000,
      interactive: false,
      maxRetries: 3,
      listenTimeoutMs: 15_000,
      callTimeoutMs: 120_000,
    }),
  rateLimiting: z
    .object({
      maxPendingRequests: z.number().int().min(1).default(5),
      maxRequestsPerMinute: z.number().int().min(1).default(10),
      cooldownAfterDenyMs: z.number().int().min(0).default(30_000),
    })
    .default({ maxPendingRequests: 5, maxRequestsPerMinute: 10, cooldownAfterDenyMs: 30_000 }),
  encryption: z
    .object({
      keySource: z.enum(["env", "file", "keychain"]).default("env"),
      keyEnvVar: z.string().default("SAG_MASTER_KEY"),
      keyFilePath: z.string().optional(),
    })
    .default({ keySource: "env", keyEnvVar: "SAG_MASTER_KEY" }),
  allowedApproverNumbers: z.array(e164).default([]),
  redactParams: z.boolean().default(true),
  audit: z
    .object({
      logDir: z.string().default("~/.openclaw/secure-approval-gateway/"),
    })
    .default({ logDir: "~/.openclaw/secure-approval-gateway/" }),
});

export function parseConfig(raw: unknown): ApprovalGatewayConfig {
  const parsed = ApprovalGatewayConfigSchema.parse(raw ?? {});

  // Default allowedApproverNumbers to include approverNumber if not set
  const allowedApproverNumbers =
    parsed.allowedApproverNumbers.length > 0
      ? parsed.allowedApproverNumbers
      : parsed.signal.approverNumber
        ? [parsed.signal.approverNumber]
        : [];

  return { ...parsed, allowedApproverNumbers } as ApprovalGatewayConfig;
}
