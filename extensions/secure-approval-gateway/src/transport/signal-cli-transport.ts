import type { ApprovalTransport, SignalReply } from "./types.js";

type SignalTransportConfig = {
  baseUrl: string;
  account: string;
  approverNumber: string;
  timeoutMs?: number;
};

type JsonRpcResponse = {
  jsonrpc?: string;
  result?: unknown;
  error?: { code?: number; message?: string };
  id?: string | number | null;
};

function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, "");
  }
  return `http://${trimmed}`.replace(/\/+$/, "");
}

export function formatRequestMessage(params: {
  requestId: string;
  toolName: string;
  params: Record<string, unknown>;
  otc: string;
  expiresAt: number;
  redactParams: boolean;
}): string {
  const expiresIn = Math.max(0, Math.round((params.expiresAt - Date.now()) / 1000));
  const paramStr = params.redactParams ? "[REDACTED]" : JSON.stringify(params.params, null, 2);

  return [
    `[APPROVAL REQUIRED]`,
    `Request: ${params.requestId}`,
    `Tool: ${params.toolName}`,
    `Params: ${paramStr}`,
    `Code: ${params.otc}`,
    `Expires in: ${expiresIn}s`,
    ``,
    `Reply with:`,
    `APPROVE ${params.requestId} ${params.otc}`,
    `or`,
    `DENY ${params.requestId} ${params.otc}`,
  ].join("\n");
}

/** Parse an incoming Signal message into an approval reply, or null. */
export function parseReply(
  messageBody: string,
  sender: string,
  timestamp: number,
): SignalReply | null {
  const trimmed = messageBody.trim();
  const match = /^(APPROVE|DENY)\s+([a-f0-9-]+)\s+(\d{6})$/i.exec(trimmed);
  if (!match) {
    return null;
  }
  const [, action, requestId, otc] = match;
  return {
    sender,
    decision: action!.toUpperCase() === "APPROVE" ? "approved" : "denied",
    requestId: requestId!,
    otc: otc!,
    timestamp,
  };
}

export function createSignalTransport(config: SignalTransportConfig): ApprovalTransport {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const timeoutMs = config.timeoutMs ?? 10_000;

  async function rpcCall(method: string, params: Record<string, unknown>): Promise<void> {
    const id = crypto.randomUUID();
    const body = JSON.stringify({ jsonrpc: "2.0", method, params, id });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${baseUrl}/api/v1/rpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: controller.signal,
      });

      if (res.status === 201) return;

      const text = await res.text();
      if (!text) {
        throw new Error(`Signal RPC empty response (status ${res.status})`);
      }

      const parsed = JSON.parse(text) as JsonRpcResponse;
      if (parsed.error) {
        throw new Error(
          `Signal RPC ${parsed.error.code ?? "unknown"}: ${parsed.error.message ?? "error"}`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async sendRequest(params) {
      const message = formatRequestMessage(params);
      try {
        await rpcCall("send", {
          message,
          recipients: [config.approverNumber],
          account: config.account,
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}
