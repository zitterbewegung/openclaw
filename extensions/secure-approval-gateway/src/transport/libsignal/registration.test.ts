import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deriveKey, generateSalt } from "../../crypto/at-rest.js";
import { CredentialStore } from "./credential-store.js";
import { RegistrationManager } from "./registration.js";

function testKey(): Buffer {
  return deriveKey("test-passphrase-registration", generateSalt());
}

function noopLogger() {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

describe("RegistrationManager", () => {
  let tempDir: string;
  let store: CredentialStore;
  let reg: RegistrationManager;

  beforeEach(() => {
    tempDir = join(tmpdir(), `reg-test-${randomBytes(8).toString("hex")}`);
    mkdirSync(tempDir, { recursive: true });
    store = new CredentialStore(join(tempDir, "store.enc"), testKey());
    reg = new RegistrationManager(store, noopLogger());
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("starts in unregistered state", () => {
    expect(reg.getState()).toBe("unregistered");
    expect(reg.isRegistered()).toBe(false);
  });

  it("progresses through registration flow", async () => {
    // Step 1: Request verification
    const step1 = await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });
    expect(step1.state).toBe("awaiting_verification");
    expect(reg.getState()).toBe("awaiting_verification");

    // Step 2: Submit verification
    const step2 = await reg.submitVerification("123456");
    expect(step2.state).toBe("verified");
    expect(reg.getState()).toBe("verified");

    // Step 3: Complete registration
    const step3 = await reg.completeRegistration("test-aci-uuid");
    expect(step3.state).toBe("registered");
    expect(reg.isRegistered()).toBe(true);
  });

  it("generates identity keys on first request", async () => {
    expect(store.getIdentity()).toBeNull();

    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });

    const identity = store.getIdentity();
    expect(identity).not.toBeNull();
    expect(identity!.phoneNumber).toBe("+15551234567");
    expect(identity!.identityKeyPair).toBeTruthy();
    expect(identity!.registrationId).toBeGreaterThan(0);
  });

  it("generates pre-keys on completion", async () => {
    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });
    await reg.submitVerification("123456");
    await reg.completeRegistration("test-aci");

    expect(store.getAllPreKeys().length).toBe(100);
    expect(store.getAllSignedPreKeys().length).toBe(1);
    expect(store.getNextPreKeyId()).toBe(101);
    expect(store.getLastSignedPreKeyRotation()).toBeGreaterThan(0);
  });

  it("sets ACI on completion", async () => {
    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });
    await reg.submitVerification("123456");
    await reg.completeRegistration("my-aci-uuid");

    expect(store.getIdentity()!.aci).toBe("my-aci-uuid");
  });

  it("rejects verification submission when not awaiting", async () => {
    const result = await reg.submitVerification("123456");
    expect(result.error).toBeDefined();
    expect(result.state).toBe("unregistered");
  });

  it("rejects completion when not verified", async () => {
    const result = await reg.completeRegistration();
    expect(result.error).toBeDefined();
    expect(result.state).toBe("unregistered");
  });

  it("returns already-registered if called again", async () => {
    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });
    await reg.submitVerification("123456");
    await reg.completeRegistration("test-aci");

    const result = await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });
    expect(result.state).toBe("registered");
    expect(result.message).toBe("Already registered");
  });

  it("rejects short verification codes", async () => {
    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });

    const result = await reg.submitVerification("12");
    expect(result.error).toBe("Code too short");
    expect(reg.getState()).toBe("awaiting_verification");
  });

  it("normalizes verification code (strips non-digits)", async () => {
    await reg.requestVerification({
      phoneNumber: "+15551234567",
      environment: "production",
      verificationMethod: "sms",
    });

    // Code with dashes should work
    const result = await reg.submitVerification("123-456");
    expect(result.state).toBe("verified");
  });

  it("restores state from stored identity", async () => {
    store.setIdentity({
      aci: "existing-aci",
      phoneNumber: "+15551234567",
      deviceId: 1,
      identityKeyPair: "keypair",
      registrationId: 42,
      password: "pw",
      registrationState: "registered",
    });

    const restored = new RegistrationManager(store, noopLogger());
    expect(restored.getState()).toBe("registered");
    expect(restored.isRegistered()).toBe(true);
  });
});
