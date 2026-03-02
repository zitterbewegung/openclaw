import { describe, expect, it, vi } from "vitest";
import { createTransport } from "./transport-factory.js";
import type { TransportConfig } from "./transport-factory.js";

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

function baseConfig(transport: "signal-cli" | "libsignal" = "signal-cli"): TransportConfig {
  return {
    transport,
    baseUrl: "http://127.0.0.1:8080",
    account: "+15551234567",
    approverNumber: "+15559876543",
    libsignal: {
      storePath: "/tmp/test-signal-store.enc",
      environment: "staging",
    },
  };
}

describe("transport-factory", () => {
  describe("createTransport", () => {
    it("creates signal-cli transport by default", () => {
      const unified = createTransport(baseConfig("signal-cli"), "master-key", noopLogger());

      expect(unified.transport).toBeDefined();
      expect(unified.transport.sendRequest).toBeTypeOf("function");
      expect(unified.startListening).toBeTypeOf("function");
      expect(unified.stopListening).toBeTypeOf("function");
      expect(unified.onReply).toBeTypeOf("function");
    });

    it("creates libsignal transport when configured", () => {
      const unified = createTransport(baseConfig("libsignal"), "master-key", noopLogger());

      expect(unified.transport).toBeDefined();
      expect(unified.transport.sendRequest).toBeTypeOf("function");
      expect(unified.startListening).toBeTypeOf("function");
      expect(unified.stopListening).toBeTypeOf("function");
      expect(unified.onReply).toBeTypeOf("function");
    });

    it("signal-cli transport registers reply handlers", () => {
      const unified = createTransport(baseConfig("signal-cli"), "master-key", noopLogger());
      const handler = vi.fn();

      // Should not throw
      unified.onReply(handler);
    });

    it("libsignal transport registers reply handlers", () => {
      const unified = createTransport(baseConfig("libsignal"), "master-key", noopLogger());
      const handler = vi.fn();

      // Should not throw
      unified.onReply(handler);
    });

    it("stop listening is safe to call without starting", () => {
      const unified = createTransport(baseConfig("signal-cli"), "master-key", noopLogger());

      // Should not throw
      unified.stopListening();
    });

    it("defaults libsignal config when not provided", () => {
      const config: TransportConfig = {
        transport: "libsignal",
        baseUrl: "http://127.0.0.1:8080",
        account: "+15551234567",
        approverNumber: "+15559876543",
      };

      const unified = createTransport(config, "master-key", noopLogger());
      expect(unified.transport).toBeDefined();
    });
  });
});
