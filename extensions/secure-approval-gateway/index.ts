import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { GatewayRequestHandlerOptions, OpenClawPluginApi } from "openclaw/plugin-sdk";
import { AuditLog } from "./src/audit/audit-log.js";
import { parseConfig } from "./src/config.js";
import { resolveMasterKey } from "./src/crypto/key-management.js";
import { createHookHandler } from "./src/hook-handler.js";
import { RequestManager } from "./src/request-manager.js";
import { createTransport } from "./src/transport/transport-factory.js";
import { InteractiveEscalationTransport } from "./src/transport/voice-approval.js";
import { createVoipEscalation } from "./src/transport/voip-escalation.js";

function resolveLogDir(dir: string): string {
  if (dir.startsWith("~")) {
    return resolve(join(homedir(), dir.slice(1)));
  }
  return resolve(dir);
}

const secureApprovalGatewayPlugin = {
  id: "secure-approval-gateway",
  name: "Secure Approval Gateway",
  description: "Human-in-the-loop approval for high-risk tool calls via Signal",

  configSchema: {
    parse(value: unknown) {
      return parseConfig(value);
    },
    uiHints: {
      enabled: { label: "Enable Approval Gateway" },
      "signal.account": { label: "Signal Account (E.164)" },
      "signal.approverNumber": { label: "Approver Number" },
      highRiskTools: { label: "High-Risk Tool Patterns" },
      "encryption.keyEnvVar": { label: "Key Env Var", sensitive: true },
    },
  },

  register(api: OpenClawPluginApi) {
    const config = parseConfig(api.pluginConfig);

    if (!config.enabled) {
      api.logger.info("[sag] Secure Approval Gateway is disabled");
      return;
    }

    if (!config.signal.account || !config.signal.approverNumber) {
      api.logger.error("[sag] signal.account and signal.approverNumber are required");
      return;
    }

    if (config.highRiskTools.length === 0) {
      api.logger.warn("[sag] No high-risk tools configured — gateway has nothing to intercept");
    }

    // Resolve master key (fail closed if unavailable)
    let masterKey: string;
    try {
      masterKey = resolveMasterKey(config.encryption);
    } catch (err) {
      api.logger.error(`[sag] ${err instanceof Error ? err.message : String(err)}`);
      api.logger.error(
        "[sag] Cannot start without encryption key — all tool calls will be allowed",
      );
      return;
    }

    // Set up audit log
    const logDir = resolveLogDir(config.audit.logDir);
    const auditLog = new AuditLog(join(logDir, "audit.jsonl"), masterKey);

    // Set up transport (signal-cli or libsignal based on config)
    const unified = createTransport(
      {
        transport: config.signal.transport,
        baseUrl: config.signal.baseUrl,
        account: config.signal.account,
        approverNumber: config.signal.approverNumber,
        libsignal: config.signal.libsignal,
      },
      masterKey,
      api.logger,
    );
    const transport = unified.transport;

    // Set up VoIP escalation (optional)
    // CRIT-1 fix: Call voicecall.initiate via the local gateway HTTP API
    const escalation = config.voipEscalation.enabled
      ? createVoipEscalation(async (method, params) => {
          try {
            const gatewayUrl = `http://127.0.0.1:18789/api/v1/rpc`;
            const res = await fetch(gatewayUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", method, params, id: `sag-${Date.now()}` }),
              signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) {
              return { ok: false, error: `Gateway returned ${res.status}` };
            }
            const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
            if (body.error) {
              return { ok: false, error: body.error.message ?? "Unknown gateway error" };
            }
            return { ok: true };
          } catch (err) {
            api.logger.error(
              `[sag] VoIP escalation failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return { ok: false, error: String(err) };
          }
        })
      : undefined;

    // Set up interactive voice approval (optional)
    let interactiveEscalation: InteractiveEscalationTransport | undefined;
    if (config.voipEscalation.enabled && config.voipEscalation.interactive) {
      const gatewayUrl = `http://127.0.0.1:18789/api/v1/rpc`;
      interactiveEscalation = new InteractiveEscalationTransport(
        {
          async initiate(params) {
            try {
              const res = await fetch(gatewayUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  method: "voicecall.initiate",
                  params: { to: params.to, message: params.message, mode: params.mode },
                  id: `sag-voice-${Date.now()}`,
                }),
                signal: AbortSignal.timeout(30_000),
              });
              const body = (await res.json()) as { result?: { callId?: string } };
              return body.result?.callId ? { callId: body.result.callId } : null;
            } catch {
              return null;
            }
          },
          async continue(params) {
            try {
              const res = await fetch(gatewayUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  method: "voicecall.continue",
                  params,
                  id: `sag-voice-${Date.now()}`,
                }),
                signal: AbortSignal.timeout(30_000),
              });
              const body = (await res.json()) as { result?: { transcript?: string } };
              return body.result?.transcript ? { transcript: body.result.transcript } : null;
            } catch {
              return null;
            }
          },
          async speak(params) {
            try {
              await fetch(gatewayUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  method: "voicecall.speak",
                  params,
                  id: `sag-voice-${Date.now()}`,
                }),
                signal: AbortSignal.timeout(10_000),
              });
              return true;
            } catch {
              return false;
            }
          },
          async end(params) {
            try {
              await fetch(gatewayUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  method: "voicecall.end",
                  params,
                  id: `sag-voice-${Date.now()}`,
                }),
                signal: AbortSignal.timeout(10_000),
              });
            } catch {
              /* best-effort */
            }
          },
        },
        {
          maxRetries: config.voipEscalation.maxRetries ?? 3,
          listenTimeoutMs: config.voipEscalation.listenTimeoutMs ?? 15_000,
          callTimeoutMs: config.voipEscalation.callTimeoutMs ?? 120_000,
        },
        api.logger,
      );
    }

    // Set up request manager
    const requestManager = new RequestManager({
      config,
      transport,
      escalation,
      interactiveEscalation,
      auditLog,
      logger: api.logger,
    });

    // Set up reply listener via unified transport
    unified.onReply((reply) => requestManager.handleReply(reply));

    // Register the before_tool_call hook (high priority so it runs early)
    const hookHandler = createHookHandler(config, requestManager);
    api.on("before_tool_call", hookHandler, { priority: 100 });

    // Register gateway methods
    api.registerGatewayMethod(
      "approval.status",
      async ({ params, respond }: GatewayRequestHandlerOptions) => {
        const requestId = typeof params?.requestId === "string" ? params.requestId.trim() : "";
        if (!requestId) {
          respond(false, { error: "requestId required" });
          return;
        }
        const request = requestManager.getRequest(requestId);
        if (!request) {
          respond(true, { found: false });
          return;
        }
        respond(true, {
          found: true,
          id: request.id,
          status: request.status,
          toolName: request.toolName,
          createdAt: request.createdAt,
          expiresAt: request.expiresAt,
          escalated: request.escalated,
        });
      },
    );

    api.registerGatewayMethod(
      "approval.list",
      async ({ respond }: GatewayRequestHandlerOptions) => {
        const pending = requestManager.listPending();
        respond(true, {
          count: pending.length,
          requests: pending.map((r) => ({
            id: r.id,
            toolName: r.toolName,
            status: r.status,
            createdAt: r.createdAt,
            expiresAt: r.expiresAt,
            escalated: r.escalated,
          })),
        });
      },
    );

    // Register background service for message listening
    api.registerService({
      id: "approval-monitor",
      start: async () => {
        if (!config.enabled) return;
        try {
          await unified.startListening();
        } catch (err) {
          api.logger.error(
            `[sag] Monitor failed to start: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      },
      stop: async () => {
        unified.stopListening();
        requestManager.shutdown();
      },
    });

    api.logger.info(
      `[sag] Secure Approval Gateway active — monitoring ${config.highRiskTools.length} tool pattern(s)`,
    );
  },
};

export default secureApprovalGatewayPlugin;
