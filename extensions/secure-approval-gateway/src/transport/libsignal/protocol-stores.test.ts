import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deriveKey, generateSalt } from "../../crypto/at-rest.js";
import { CredentialStore } from "./credential-store.js";
import { ProtocolStores } from "./protocol-stores.js";

function testKey(): Buffer {
  const salt = generateSalt();
  return deriveKey("test-passphrase-protocol-stores", salt);
}

describe("ProtocolStores", () => {
  let tempDir: string;
  let credentialStore: CredentialStore;
  let stores: ProtocolStores;

  beforeEach(() => {
    tempDir = join(tmpdir(), `proto-stores-test-${randomBytes(8).toString("hex")}`);
    mkdirSync(tempDir, { recursive: true });
    const storePath = join(tempDir, "signal-store.enc");
    credentialStore = new CredentialStore(storePath, testKey());
    stores = new ProtocolStores(credentialStore);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("IdentityKeyStore", () => {
    it("returns null when no identity set", () => {
      expect(stores.identity.getIdentityKeyPair()).toBeNull();
      expect(stores.identity.getLocalRegistrationId()).toBeNull();
    });

    it("returns identity data when set", () => {
      credentialStore.setIdentity({
        aci: "test-aci",
        phoneNumber: "+15551234567",
        deviceId: 1,
        identityKeyPair: "base64-key-pair",
        registrationId: 42,
        password: "pw",
        registrationState: "registered",
      });

      expect(stores.identity.getIdentityKeyPair()).toBe("base64-key-pair");
      expect(stores.identity.getLocalRegistrationId()).toBe(42);
    });

    it("trusts new contacts (TOFU)", () => {
      expect(stores.identity.isTrustedIdentity("new-aci", "pubkey1")).toBe(true);
      expect(stores.identity.saveIdentity("new-aci", "pubkey1")).toBe(true);
    });

    it("trusts unchanged identity", () => {
      stores.identity.saveIdentity("aci1", "pubkey1");
      expect(stores.identity.isTrustedIdentity("aci1", "pubkey1")).toBe(true);
      expect(stores.identity.saveIdentity("aci1", "pubkey1")).toBe(true);
    });

    it("rejects changed identity (logs warning)", () => {
      const warnings: string[] = [];
      const loggedStores = new ProtocolStores(credentialStore, {
        info: () => {},
        warn: (msg) => warnings.push(msg),
      });

      loggedStores.identity.saveIdentity("aci1", "pubkey1");
      const trusted = loggedStores.identity.saveIdentity("aci1", "pubkey2");

      expect(trusted).toBe(false);
      expect(warnings.some((w) => w.includes("Identity key changed"))).toBe(true);
      // Original key is preserved — not overwritten
      expect(loggedStores.identity.getIdentity("aci1")).toBe("pubkey1");
    });

    it("detects untrusted identity (different key)", () => {
      stores.identity.saveIdentity("aci1", "pubkey1");
      expect(stores.identity.isTrustedIdentity("aci1", "different-key")).toBe(false);
    });
  });

  describe("PreKeyStore", () => {
    it("saves and retrieves pre-keys", () => {
      stores.preKey.savePreKey(1, "keypair1");
      expect(stores.preKey.getPreKey(1)).toBe("keypair1");
    });

    it("returns undefined for missing pre-key", () => {
      expect(stores.preKey.getPreKey(999)).toBeUndefined();
    });

    it("removes pre-keys", () => {
      stores.preKey.savePreKey(1, "keypair1");
      stores.preKey.removePreKey(1);
      expect(stores.preKey.getPreKey(1)).toBeUndefined();
    });
  });

  describe("SignedPreKeyStore", () => {
    it("saves and retrieves signed pre-keys", () => {
      stores.signedPreKey.saveSignedPreKey(1, "keypair1", "signature1");
      const key = stores.signedPreKey.getSignedPreKey(1);
      expect(key).toEqual({ keyPair: "keypair1", signature: "signature1" });
    });

    it("returns undefined for missing signed pre-key", () => {
      expect(stores.signedPreKey.getSignedPreKey(999)).toBeUndefined();
    });

    it("removes signed pre-keys", () => {
      stores.signedPreKey.saveSignedPreKey(1, "keypair1", "sig1");
      stores.signedPreKey.removeSignedPreKey(1);
      expect(stores.signedPreKey.getSignedPreKey(1)).toBeUndefined();
    });
  });

  describe("SessionStore", () => {
    it("saves and retrieves sessions", () => {
      stores.session.saveSession("aci1.1", "session-record");
      expect(stores.session.getSession("aci1.1")).toBe("session-record");
    });

    it("returns undefined for missing session", () => {
      expect(stores.session.getSession("unknown.1")).toBeUndefined();
    });

    it("checks session existence", () => {
      expect(stores.session.hasSession("aci1.1")).toBe(false);
      stores.session.saveSession("aci1.1", "record");
      expect(stores.session.hasSession("aci1.1")).toBe(true);
    });

    it("removes sessions", () => {
      stores.session.saveSession("aci1.1", "record");
      stores.session.removeSession("aci1.1");
      expect(stores.session.hasSession("aci1.1")).toBe(false);
    });

    it("gets sessions for a specific ACI", () => {
      stores.session.saveSession("aci1.1", "record1");
      stores.session.saveSession("aci1.2", "record2");
      stores.session.saveSession("aci2.1", "record3");

      const sessions = stores.session.getSessionsForAci("aci1");
      expect(sessions).toHaveLength(2);
      expect(sessions.map((s) => s.address).sort()).toEqual(["aci1.1", "aci1.2"]);
    });
  });

  describe("SenderKeyStore", () => {
    it("saves and retrieves sender keys", () => {
      stores.senderKey.saveSenderKey("dist1", "addr1", "sender-key-record");
      expect(stores.senderKey.getSenderKey("dist1", "addr1")).toBe("sender-key-record");
    });

    it("returns undefined for missing sender key", () => {
      expect(stores.senderKey.getSenderKey("dist1", "unknown")).toBeUndefined();
    });
  });

  describe("ProtocolStores.save", () => {
    it("flushes all changes to disk", () => {
      stores.identity.saveIdentity("aci1", "pubkey1");
      stores.preKey.savePreKey(1, "pk1");
      stores.session.saveSession("aci1.1", "rec1");
      stores.save();

      // Verify store is no longer dirty after flush
      // Actual persistence round-trip is tested in credential-store.test.ts
      expect(credentialStore.isDirty()).toBe(false);
    });
  });
});
