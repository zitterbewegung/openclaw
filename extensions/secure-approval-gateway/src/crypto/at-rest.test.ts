import { describe, expect, it } from "vitest";
import {
  decrypt,
  decryptWithKey,
  deriveKey,
  encrypt,
  encryptWithKey,
  generateSalt,
} from "./at-rest.js";

describe("AES-256-GCM encryption (legacy per-salt API)", () => {
  const masterKey = "test-master-key-for-unit-tests-32chars!";

  it("encrypts and decrypts successfully", () => {
    const plaintext = "sensitive audit data";
    const encrypted = encrypt(plaintext, masterKey);
    const decrypted = decrypt(encrypted, masterKey);
    expect(decrypted).toBe(plaintext);
  });

  it("produces different ciphertext each time (random IV/salt)", () => {
    const plaintext = "same data";
    const a = encrypt(plaintext, masterKey);
    const b = encrypt(plaintext, masterKey);
    expect(a).not.toBe(b);
    expect(decrypt(a, masterKey)).toBe(plaintext);
    expect(decrypt(b, masterKey)).toBe(plaintext);
  });

  it("fails with wrong key", () => {
    const encrypted = encrypt("secret", masterKey);
    expect(() => decrypt(encrypted, "wrong-key-that-is-also-long-enough!!")).toThrow();
  });

  it("fails with truncated ciphertext", () => {
    expect(() => decrypt("short", masterKey)).toThrow("Ciphertext too short");
  });

  it("handles empty string", () => {
    const encrypted = encrypt("", masterKey);
    const decrypted = decrypt(encrypted, masterKey);
    expect(decrypted).toBe("");
  });

  it("handles unicode", () => {
    const plaintext = "Approval data with unicode: \u2714\uFE0F \uD83D\uDD12";
    const encrypted = encrypt(plaintext, masterKey);
    const decrypted = decrypt(encrypted, masterKey);
    expect(decrypted).toBe(plaintext);
  });
});

describe("AES-256-GCM with pre-derived key (H-2 fix)", () => {
  const masterKey = "test-master-key-for-unit-tests-32chars!";

  it("encryptWithKey/decryptWithKey round-trips", () => {
    const salt = generateSalt();
    const key = deriveKey(masterKey, salt);
    const plaintext = "pre-derived key encryption test";
    const encrypted = encryptWithKey(plaintext, key);
    const decrypted = decryptWithKey(encrypted, key);
    expect(decrypted).toBe(plaintext);
  });

  it("produces different ciphertext each time (random IV)", () => {
    const salt = generateSalt();
    const key = deriveKey(masterKey, salt);
    const plaintext = "same data";
    const a = encryptWithKey(plaintext, key);
    const b = encryptWithKey(plaintext, key);
    expect(a).not.toBe(b);
    expect(decryptWithKey(a, key)).toBe(plaintext);
    expect(decryptWithKey(b, key)).toBe(plaintext);
  });

  it("fails with wrong key", () => {
    const key1 = deriveKey(masterKey, generateSalt());
    const key2 = deriveKey(masterKey, generateSalt());
    const encrypted = encryptWithKey("secret", key1);
    expect(() => decryptWithKey(encrypted, key2)).toThrow();
  });

  it("fails with truncated ciphertext", () => {
    const key = deriveKey(masterKey, generateSalt());
    expect(() => decryptWithKey("short", key)).toThrow("Ciphertext too short");
  });

  it("generateSalt returns 16-byte buffer", () => {
    const salt = generateSalt();
    expect(Buffer.isBuffer(salt)).toBe(true);
    expect(salt.length).toBe(16);
  });

  it("deriveKey returns 32-byte buffer", () => {
    const salt = generateSalt();
    const key = deriveKey(masterKey, salt);
    expect(Buffer.isBuffer(key)).toBe(true);
    expect(key.length).toBe(32);
  });
});
