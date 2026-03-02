import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionManager } from "./connection-manager.js";
import type {
  ChatConnection,
  ChatConnectionFactory,
  ConnectionCredentials,
  ConnectionConfig,
} from "./connection-manager.js";

function testCredentials(): ConnectionCredentials {
  return { aci: "test-aci", deviceId: 1, password: "test-pw" };
}

function testConfig(overrides?: Partial<ConnectionConfig>): ConnectionConfig {
  return {
    environment: "staging",
    heartbeatIntervalMs: 100,
    maxReconnectAttempts: 3,
    reconnectBaseDelayMs: 10,
    reconnectMaxDelayMs: 100,
    ...overrides,
  };
}

function mockConnection(overrides?: Partial<ChatConnection>): ChatConnection {
  return {
    send: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
    ...overrides,
  };
}

describe("ConnectionManager", () => {
  let onCloseFn: ((reason?: string) => void) | undefined;

  function createFactory(conn?: ChatConnection): ChatConnectionFactory {
    return vi.fn(async (_creds, _config, _onMsg, onClose) => {
      onCloseFn = onClose;
      return conn ?? mockConnection();
    }) as ChatConnectionFactory;
  }

  afterEach(() => {
    vi.useRealTimers();
    onCloseFn = undefined;
  });

  it("starts in disconnected state", () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    expect(mgr.getState()).toBe("disconnected");
    expect(mgr.isConnected()).toBe(false);
  });

  it("connects successfully", async () => {
    const conn = mockConnection();
    const factory = createFactory(conn);
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());

    await mgr.connect();

    expect(mgr.getState()).toBe("connected");
    expect(mgr.isConnected()).toBe(true);
    expect(factory).toHaveBeenCalledOnce();
  });

  it("fires onConnected listener", async () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    const onConnected = vi.fn();
    mgr.addListener({ onConnected });

    await mgr.connect();

    expect(onConnected).toHaveBeenCalledOnce();
  });

  it("disconnects cleanly", async () => {
    const conn = mockConnection();
    const factory = createFactory(conn);
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    await mgr.connect();

    mgr.disconnect();

    expect(mgr.getState()).toBe("disconnected");
    expect(conn.disconnect).toHaveBeenCalledOnce();
  });

  it("fires onDisconnected listener", async () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    const onDisconnected = vi.fn();
    mgr.addListener({ onDisconnected });

    await mgr.connect();
    mgr.disconnect();

    expect(onDisconnected).toHaveBeenCalledWith("intentional");
  });

  it("sends data when connected", async () => {
    const conn = mockConnection();
    const factory = createFactory(conn);
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    await mgr.connect();

    const data = new Uint8Array([1, 2, 3]);
    await mgr.send(data);

    expect(conn.send).toHaveBeenCalledWith(data);
  });

  it("throws when sending while disconnected", async () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());

    await expect(mgr.send(new Uint8Array([1]))).rejects.toThrow("Not connected");
  });

  it("does not reconnect on intentional disconnect", async () => {
    vi.useFakeTimers();
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    await mgr.connect();

    mgr.disconnect();

    // Advance time past any reconnect delay
    await vi.advanceTimersByTimeAsync(1000);

    // Factory should have been called only once (initial connect)
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("attempts reconnection on unexpected disconnect", async () => {
    vi.useFakeTimers();
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    const onReconnecting = vi.fn();
    mgr.addListener({ onReconnecting });

    await mgr.connect();

    // Simulate unexpected disconnect
    onCloseFn?.("network_error");

    expect(mgr.getState()).toBe("reconnecting");
    expect(onReconnecting).toHaveBeenCalledWith(1);

    // Advance past first reconnect delay
    await vi.advanceTimersByTimeAsync(50);

    // Factory called again for reconnect
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("gives up after max reconnect attempts", async () => {
    vi.useFakeTimers();

    // First connect succeeds, then simulate unexpected disconnect
    // The reconnect attempts will all fail
    let callCount = 0;
    const factory = vi.fn(async (_creds, _config, _onMsg, onClose) => {
      callCount++;
      if (callCount === 1) {
        onCloseFn = onClose;
        return mockConnection();
      }
      throw new Error("connection failed");
    }) as unknown as ChatConnectionFactory;

    const mgr = new ConnectionManager(
      factory,
      testCredentials(),
      testConfig({ maxReconnectAttempts: 2 }),
    );

    await mgr.connect();
    expect(mgr.getState()).toBe("connected");

    // Trigger unexpected disconnect
    onCloseFn?.("network_error");

    // Advance through all reconnect attempts
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(500);
    }

    expect(mgr.getState()).toBe("failed");
  });

  it("removes listener", async () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());
    const onConnected = vi.fn();
    const listener = { onConnected };

    mgr.addListener(listener);
    mgr.removeListener(listener);

    await mgr.connect();

    expect(onConnected).not.toHaveBeenCalled();
  });

  it("can recover from failed state by calling connect()", async () => {
    vi.useFakeTimers();

    let callCount = 0;
    const factory = vi.fn(async (_creds, _config, _onMsg, onClose) => {
      callCount++;
      if (callCount === 1) {
        onCloseFn = onClose;
        return mockConnection();
      }
      if (callCount <= 3) {
        throw new Error("connection failed");
      }
      // Recovery connect succeeds
      return mockConnection();
    }) as unknown as ChatConnectionFactory;

    const mgr = new ConnectionManager(
      factory,
      testCredentials(),
      testConfig({ maxReconnectAttempts: 2 }),
    );

    await mgr.connect();
    onCloseFn?.("network_error");

    // Exhaust reconnect attempts
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(mgr.getState()).toBe("failed");

    // Manual recovery
    vi.useRealTimers();
    await mgr.connect();
    expect(mgr.getState()).toBe("connected");
  });

  it("is idempotent when already connected", async () => {
    const factory = createFactory();
    const mgr = new ConnectionManager(factory, testCredentials(), testConfig());

    await mgr.connect();
    await mgr.connect(); // should be a no-op

    expect(factory).toHaveBeenCalledTimes(1);
  });
});
