import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveKey, generateSalt } from "../../crypto/at-rest.js";
import { CredentialStore } from "./credential-store.js";
import { ProtocolStores } from "./protocol-stores.js";
import { SessionManager } from "./session-manager.js";
import type { KeyUploader, AciResolver } from "./session-manager.js";

function testKey(): Buffer {
  return deriveKey("test-passphrase-session-mgr", generateSalt());
}

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

describe("SessionManager", () => {
  let tempDir: string;
  let credentialStore: CredentialStore;
  let protocolStores: ProtocolStores;

  beforeEach(() => {
    tempDir = join(tmpdir(), `session-mgr-test-${randomBytes(8).toString("hex")}`);
    mkdirSync(tempDir, { recursive: true });
    credentialStore = new CredentialStore(join(tempDir, "store.enc"), testKey());
    protocolStores = new ProtocolStores(credentialStore);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("key rotation", () => {
    it("rotates signed pre-key when stale", async () => {
      // Set last rotation to 49 hours ago
      const staleTime = Date.now() - 49 * 60 * 60 * 1000;
      credentialStore.setLastSignedPreKeyRotation(staleTime);
      credentialStore.setNextSignedPreKeyId(1);

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const rotated = await mgr.rotateSignedPreKeyIfNeeded();

      expect(rotated).toBe(true);
      expect(credentialStore.getNextSignedPreKeyId()).toBe(2);
      expect(credentialStore.getLastSignedPreKeyRotation()).toBeGreaterThan(staleTime);
    });

    it("does not rotate when not yet due", async () => {
      // Set last rotation to 1 hour ago
      credentialStore.setLastSignedPreKeyRotation(Date.now() - 60 * 60 * 1000);

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const rotated = await mgr.rotateSignedPreKeyIfNeeded();

      expect(rotated).toBe(false);
    });

    it("uploads signed pre-key when uploader provided", async () => {
      credentialStore.setLastSignedPreKeyRotation(0); // force rotation
      credentialStore.setNextSignedPreKeyId(5);

      const uploader: KeyUploader = {
        uploadPreKeys: vi.fn().mockResolvedValue(undefined),
        uploadSignedPreKey: vi.fn().mockResolvedValue(undefined),
      };

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger(), uploader);
      await mgr.rotateSignedPreKeyIfNeeded();

      expect(uploader.uploadSignedPreKey).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }));
    });

    it("prunes old signed pre-keys (keeps last 3)", async () => {
      // Create 5 signed pre-keys with different timestamps
      for (let i = 1; i <= 5; i++) {
        credentialStore.setSignedPreKey({
          id: i,
          keyPair: `spk${i}`,
          signature: `sig${i}`,
          createdAt: i * 1000,
        });
      }
      credentialStore.setNextSignedPreKeyId(6);
      credentialStore.setLastSignedPreKeyRotation(0);

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      await mgr.rotateSignedPreKeyIfNeeded();

      // Should have pruned to 3 + the new one = max 4
      // Actually keeps newest 3 after rotation, so oldest get pruned
      const all = credentialStore.getAllSignedPreKeys();
      expect(all.length).toBeLessThanOrEqual(4);
    });
  });

  describe("pre-key replenishment", () => {
    it("replenishes when count is below minimum", async () => {
      // Start with fewer than 10 pre-keys
      for (let i = 1; i <= 5; i++) {
        credentialStore.setPreKey({ id: i, keyPair: `pk${i}` });
      }
      credentialStore.setNextPreKeyId(6);

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const replenished = await mgr.replenishPreKeysIfNeeded();

      expect(replenished).toBe(true);
      expect(credentialStore.getAllPreKeys().length).toBe(105); // 5 existing + 100 new
      expect(credentialStore.getNextPreKeyId()).toBe(106);
    });

    it("does not replenish when enough keys exist", async () => {
      for (let i = 1; i <= 50; i++) {
        credentialStore.setPreKey({ id: i, keyPair: `pk${i}` });
      }

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const replenished = await mgr.replenishPreKeysIfNeeded();

      expect(replenished).toBe(false);
    });

    it("uploads pre-keys when uploader provided", async () => {
      credentialStore.setNextPreKeyId(1);
      // 0 pre-keys, so replenishment triggers

      const uploader: KeyUploader = {
        uploadPreKeys: vi.fn().mockResolvedValue(undefined),
        uploadSignedPreKey: vi.fn().mockResolvedValue(undefined),
      };

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger(), uploader);
      await mgr.replenishPreKeysIfNeeded();

      expect(uploader.uploadPreKeys).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ id: 1 })]),
      );
    });
  });

  describe("ACI resolution", () => {
    it("resolves phone number to ACI", async () => {
      const resolver: AciResolver = {
        resolve: vi.fn().mockResolvedValue("resolved-aci-uuid"),
      };

      const mgr = new SessionManager(
        credentialStore,
        protocolStores,
        noopLogger(),
        undefined,
        resolver,
      );
      const aci = await mgr.resolveAci("+15551234567");

      expect(aci).toBe("resolved-aci-uuid");
      expect(resolver.resolve).toHaveBeenCalledWith("+15551234567");
    });

    it("returns null when resolver not configured", async () => {
      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const aci = await mgr.resolveAci("+15551234567");

      expect(aci).toBeNull();
    });

    it("returns null when resolution fails", async () => {
      const resolver: AciResolver = {
        resolve: vi.fn().mockRejectedValue(new Error("network error")),
      };

      const mgr = new SessionManager(
        credentialStore,
        protocolStores,
        noopLogger(),
        undefined,
        resolver,
      );
      const aci = await mgr.resolveAci("+15551234567");

      expect(aci).toBeNull();
    });
  });

  describe("session tracking", () => {
    it("checks session existence", () => {
      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());

      expect(mgr.hasSession("aci1", 1)).toBe(false);

      protocolStores.session.saveSession("aci1.1", "record");
      expect(mgr.hasSession("aci1", 1)).toBe(true);
    });
  });

  describe("key stats", () => {
    it("reports current key counts", () => {
      credentialStore.setPreKey({ id: 1, keyPair: "pk1" });
      credentialStore.setPreKey({ id: 2, keyPair: "pk2" });
      credentialStore.setSignedPreKey({ id: 1, keyPair: "spk1", signature: "s", createdAt: 0 });
      credentialStore.setSession({ address: "a.1", record: "r" });

      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());
      const stats = mgr.getKeyStats();

      expect(stats.preKeys).toBe(2);
      expect(stats.signedPreKeys).toBe(1);
      expect(stats.sessions).toBe(1);
    });
  });

  describe("lifecycle", () => {
    it("starts and stops cleanly", () => {
      const mgr = new SessionManager(credentialStore, protocolStores, noopLogger());

      // Should not throw
      mgr.start();
      mgr.stop();
      mgr.stop(); // double stop is safe
    });
  });
});
