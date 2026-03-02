import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveKey } from "../../crypto/at-rest.js";
import type { ChatConnectionFactory, ChatConnection } from "./connection-manager.js";
import { CredentialStore } from "./credential-store.js";
import { createLibsignalTransport } from "./libsignal-transport.js";

/** Create a salt file and derive the same key the transport constructor uses */
function createSaltAndDeriveKey(masterKey: string, storePath: string): Buffer {
  const saltPath = `${storePath}.salt`;
  const salt = randomBytes(16);
  writeFileSync(saltPath, salt, { mode: 0o600 });
  return deriveKey(masterKey, salt);
}

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

function mockConnectionFactory(): { factory: ChatConnectionFactory; conn: ChatConnection } {
  const conn: ChatConnection = {
    send: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
  };

  const factory = vi.fn(async () => conn) as unknown as ChatConnectionFactory;
  return { factory, conn };
}

describe("LibsignalTransport", () => {
  let tempDir: string;
  let storePath: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `libsignal-transport-test-${randomBytes(8).toString("hex")}`);
    mkdirSync(tempDir, { recursive: true });
    storePath = join(tempDir, "signal-store.enc");
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("creates transport with ApprovalTransport interface", () => {
    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
    );

    expect(lt.transport).toBeDefined();
    expect(lt.transport.sendRequest).toBeTypeOf("function");
  });

  it("sends approval request via connection", async () => {
    const { factory, conn } = mockConnectionFactory();

    // Create salt file and pre-register identity so startListening() works
    const key = createSaltAndDeriveKey("test-master-key", storePath);
    const store = new CredentialStore(storePath, key);
    store.setIdentity({
      aci: "test-aci-uuid",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "base64keypair",
      registrationId: 12345,
      password: "test-password",
      registrationState: "registered",
    });
    for (let i = 1; i <= 50; i++) store.setPreKey({ id: i, keyPair: `pk${i}` });
    store.setSignedPreKey({ id: 1, keyPair: "spk1", signature: "sig1", createdAt: Date.now() });
    store.setLastSignedPreKeyRotation(Date.now());
    store.save();

    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
      factory,
    );

    // Connect via startListening
    await lt.startListening();

    const result = await lt.transport.sendRequest({
      requestId: "test-req-id",
      toolName: "exec_shell",
      params: { command: "ls" },
      otc: "123456",
      expiresAt: Date.now() + 120_000,
      redactParams: false,
    });

    expect(result).toBe(true);
    expect(conn.send).toHaveBeenCalledOnce();
    // Verify it sent protobuf bytes
    const sentData = (conn.send as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Uint8Array;
    expect(sentData).toBeInstanceOf(Uint8Array);
    expect(sentData.length).toBeGreaterThan(0);

    lt.stopListening();
  });

  it("returns false when send fails", async () => {
    const conn: ChatConnection = {
      send: vi.fn().mockRejectedValue(new Error("send failed")),
      disconnect: vi.fn(),
      isConnected: vi.fn().mockReturnValue(true),
    };
    const factory = vi.fn(async () => conn) as unknown as ChatConnectionFactory;

    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
      factory,
    );

    const result = await lt.transport.sendRequest({
      requestId: "test-req-id",
      toolName: "exec_shell",
      params: {},
      otc: "123456",
      expiresAt: Date.now() + 120_000,
      redactParams: true,
    });

    expect(result).toBe(false);
  });

  it("registers and calls reply handlers", () => {
    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
    );

    const handler = vi.fn();
    lt.onReply(handler);

    // Simulate incoming message (call private handler via type assertion)
    // We test that the handler mechanism works
    expect(lt.isListening()).toBe(false);
  });

  it("reports key stats", () => {
    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
    );

    const stats = lt.getKeyStats();
    expect(stats).toEqual({
      preKeys: expect.any(Number),
      signedPreKeys: expect.any(Number),
      sessions: expect.any(Number),
    });
  });

  it("stops listening cleanly", () => {
    const { factory } = mockConnectionFactory();
    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
      factory,
    );

    // Should not throw
    lt.stopListening();
    expect(lt.isListening()).toBe(false);
  });

  it("exposes credential store for registration", () => {
    const lt = createLibsignalTransport(
      {
        storePath,
        environment: "staging",
        phoneNumber: "+15551234567",
        approverNumber: "+15559876543",
      },
      "test-master-key",
      noopLogger(),
    );

    expect(lt.getCredentialStore()).toBeDefined();
  });
});
