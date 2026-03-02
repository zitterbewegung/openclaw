import type { RequestManager } from "./request-manager.js";
import type { ApprovalGatewayConfig } from "./types.js";

/**
 * Match a tool name against configured high-risk tool patterns.
 * Supports simple glob patterns: `*` matches any sequence of chars.
 */
export function matchesHighRiskTool(toolName: string, patterns: string[]): boolean {
  for (const pattern of patterns) {
    if (pattern === toolName) return true;
    if (pattern.includes("*")) {
      const regex = new RegExp(
        "^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
      );
      if (regex.test(toolName)) return true;
    }
  }
  return false;
}

type BeforeToolCallEvent = {
  toolName: string;
  params: Record<string, unknown>;
};

type BeforeToolCallResult = {
  block?: boolean;
  blockReason?: string;
};

/**
 * Create the `before_tool_call` hook handler for the approval gateway.
 */
export function createHookHandler(
  config: ApprovalGatewayConfig,
  requestManager: RequestManager,
): (event: BeforeToolCallEvent) => Promise<BeforeToolCallResult | void> {
  return async (event: BeforeToolCallEvent) => {
    if (!config.enabled) return;
    if (!matchesHighRiskTool(event.toolName, config.highRiskTools)) return;

    const result = await requestManager.createAndAwait(event.toolName, event.params);

    if (!result || result.decision !== "approved") {
      return {
        block: true,
        blockReason: result
          ? `Tool '${event.toolName}' denied by approver`
          : `Tool '${event.toolName}' denied: approval not received`,
      };
    }

    // Approved — allow the tool call to proceed
    return;
  };
}
