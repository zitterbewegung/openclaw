import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deriveKey, generateSalt } from "../../crypto/at-rest.js";
import { CredentialStore } from "./credential-store.js";

function testKey(): Buffer {
  const salt = generateSalt();
  return deriveKey("test-passphrase-for-credential-store", salt);
}

describe("CredentialStore", () => {
  let tempDir: string;
  let storePath: string;
  let key: Buffer;

  beforeEach(() => {
    tempDir = join(tmpdir(), `cred-store-test-${randomBytes(8).toString("hex")}`);
    mkdirSync(tempDir, { recursive: true });
    storePath = join(tempDir, "signal-store.enc");
    key = testKey();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("initializes with empty data when no file exists", () => {
    const store = new CredentialStore(storePath, key);
    expect(store.getIdentity()).toBeNull();
    expect(store.getAllPreKeys()).toEqual([]);
    expect(store.getAllSignedPreKeys()).toEqual([]);
    expect(store.getAllSessions()).toEqual([]);
  });

  it("saves and loads identity data", () => {
    const store = new CredentialStore(storePath, key);
    store.setIdentity({
      aci: "test-aci-uuid",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "base64keypair",
      registrationId: 12345,
      password: "server-password",
      registrationState: "registered",
    });
    store.save();

    // Load in a new store instance
    const store2 = new CredentialStore(storePath, key);
    const id = store2.getIdentity();
    expect(id).not.toBeNull();
    expect(id!.aci).toBe("test-aci-uuid");
    expect(id!.phoneNumber).toBe("+15551234567");
    expect(id!.registrationId).toBe(12345);
  });

  it("manages pre-keys", () => {
    const store = new CredentialStore(storePath, key);

    store.setPreKey({ id: 1, keyPair: "key1" });
    store.setPreKey({ id: 2, keyPair: "key2" });
    expect(store.getAllPreKeys()).toHaveLength(2);
    expect(store.getPreKey(1)?.keyPair).toBe("key1");

    // Update existing
    store.setPreKey({ id: 1, keyPair: "key1-updated" });
    expect(store.getAllPreKeys()).toHaveLength(2);
    expect(store.getPreKey(1)?.keyPair).toBe("key1-updated");

    // Remove
    store.removePreKey(1);
    expect(store.getAllPreKeys()).toHaveLength(1);
    expect(store.getPreKey(1)).toBeUndefined();
  });

  it("manages signed pre-keys", () => {
    const store = new CredentialStore(storePath, key);

    store.setSignedPreKey({
      id: 1,
      keyPair: "spk1",
      signature: "sig1",
      createdAt: Date.now(),
    });
    expect(store.getSignedPreKey(1)?.keyPair).toBe("spk1");

    store.removeSignedPreKey(1);
    expect(store.getSignedPreKey(1)).toBeUndefined();
  });

  it("manages sessions", () => {
    const store = new CredentialStore(storePath, key);

    store.setSession({ address: "aci1.1", record: "session1" });
    store.setSession({ address: "aci2.1", record: "session2" });
    expect(store.getAllSessions()).toHaveLength(2);
    expect(store.getSession("aci1.1")?.record).toBe("session1");

    store.removeSession("aci1.1");
    expect(store.getAllSessions()).toHaveLength(1);
  });

  it("manages sender keys", () => {
    const store = new CredentialStore(storePath, key);

    store.setSenderKey({ key: "dist1::addr1", record: "senderkey1" });
    expect(store.getSenderKey("dist1::addr1")?.record).toBe("senderkey1");

    // Update
    store.setSenderKey({ key: "dist1::addr1", record: "senderkey1-updated" });
    expect(store.getSenderKey("dist1::addr1")?.record).toBe("senderkey1-updated");
  });

  it("manages known identities (TOFU)", () => {
    const store = new CredentialStore(storePath, key);

    expect(store.getKnownIdentity("aci1")).toBeUndefined();
    store.setKnownIdentity("aci1", "pubkey1");
    expect(store.getKnownIdentity("aci1")).toBe("pubkey1");
  });

  it("tracks pre-key ID counters", () => {
    const store = new CredentialStore(storePath, key);

    expect(store.getNextPreKeyId()).toBe(1);
    store.setNextPreKeyId(100);
    store.save();

    const store2 = new CredentialStore(storePath, key);
    expect(store2.getNextPreKeyId()).toBe(100);
  });

  it("tracks signed pre-key rotation timestamp", () => {
    const store = new CredentialStore(storePath, key);

    expect(store.getLastSignedPreKeyRotation()).toBe(0);
    const now = Date.now();
    store.setLastSignedPreKeyRotation(now);
    store.save();

    const store2 = new CredentialStore(storePath, key);
    expect(store2.getLastSignedPreKeyRotation()).toBe(now);
  });

  it("only writes when dirty", () => {
    const store = new CredentialStore(storePath, key);
    store.save(); // Nothing to save
    expect(existsSync(storePath)).toBe(false);

    store.setIdentity({
      aci: "test",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "kp",
      registrationId: 1,
      password: "pw",
      registrationState: "registered",
    });
    expect(store.isDirty()).toBe(true);
    store.save();
    expect(store.isDirty()).toBe(false);
    expect(existsSync(storePath)).toBe(true);
  });

  it("encrypts data at rest", () => {
    const store = new CredentialStore(storePath, key);
    store.setIdentity({
      aci: "secret-aci",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "secret-key",
      registrationId: 1,
      password: "secret-password",
      registrationState: "registered",
    });
    store.save();

    // Raw file should not contain plaintext
    const raw = readFileSync(storePath, "utf8");
    expect(raw).not.toContain("secret-aci");
    expect(raw).not.toContain("secret-password");
  });

  it("throws when decryption fails (wrong key)", () => {
    const store = new CredentialStore(storePath, key);
    store.setIdentity({
      aci: "test",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "kp",
      registrationId: 1,
      password: "pw",
      registrationState: "registered",
    });
    store.save();

    // Load with different key — should throw, not silently return empty
    const wrongKey = testKey();
    expect(() => new CredentialStore(storePath, wrongKey)).toThrow();
  });

  it("creates parent directories if needed", () => {
    const nestedPath = join(tempDir, "nested", "deep", "store.enc");
    const store = new CredentialStore(nestedPath, key);
    store.setIdentity({
      aci: "test",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "kp",
      registrationId: 1,
      password: "pw",
      registrationState: "registered",
    });
    store.save();
    expect(existsSync(nestedPath)).toBe(true);
  });

  it("persists full state across reload", () => {
    const store = new CredentialStore(storePath, key);
    store.setIdentity({
      aci: "test-aci",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "kp",
      registrationId: 42,
      password: "pw",
      registrationState: "registered",
    });
    store.setPreKey({ id: 10, keyPair: "pk10" });
    store.setSignedPreKey({ id: 1, keyPair: "spk1", signature: "sig", createdAt: 1000 });
    store.setSession({ address: "addr.1", record: "rec" });
    store.setSenderKey({ key: "sk1", record: "skr1" });
    store.setKnownIdentity("remote-aci", "remote-pub");
    store.setNextPreKeyId(11);
    store.setNextSignedPreKeyId(2);
    store.setLastSignedPreKeyRotation(5000);
    store.save();

    const store2 = new CredentialStore(storePath, key);
    expect(store2.getIdentity()?.registrationId).toBe(42);
    expect(store2.getPreKey(10)?.keyPair).toBe("pk10");
    expect(store2.getSignedPreKey(1)?.signature).toBe("sig");
    expect(store2.getSession("addr.1")?.record).toBe("rec");
    expect(store2.getSenderKey("sk1")?.record).toBe("skr1");
    expect(store2.getKnownIdentity("remote-aci")).toBe("remote-pub");
    expect(store2.getNextPreKeyId()).toBe(11);
    expect(store2.getNextSignedPreKeyId()).toBe(2);
    expect(store2.getLastSignedPreKeyRotation()).toBe(5000);
  });
});
