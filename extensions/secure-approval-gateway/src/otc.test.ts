import { describe, expect, it } from "vitest";
import { generateOtc, generateOtcSalt, hashOtc, verifyOtc } from "./otc.js";

describe("generateOtc", () => {
  it("generates a 6-digit string", () => {
    const otc = generateOtc();
    expect(otc).toMatch(/^\d{6}$/);
    expect(Number(otc)).toBeGreaterThanOrEqual(100_000);
    expect(Number(otc)).toBeLessThanOrEqual(999_999);
  });

  it("generates different codes", () => {
    const codes = new Set(Array.from({ length: 20 }, () => generateOtc()));
    // With 900k possible values, 20 draws should give at least 2 unique
    expect(codes.size).toBeGreaterThan(1);
  });
});

describe("generateOtcSalt", () => {
  it("returns a 32-char hex string (16 bytes)", () => {
    const salt = generateOtcSalt();
    expect(salt).toMatch(/^[a-f0-9]{32}$/);
  });

  it("generates different salts", () => {
    const a = generateOtcSalt();
    const b = generateOtcSalt();
    expect(a).not.toBe(b);
  });
});

describe("hashOtc", () => {
  it("returns a 64-char hex string", () => {
    const salt = generateOtcSalt();
    const hash = hashOtc("123456", salt);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is deterministic with same salt", () => {
    const salt = generateOtcSalt();
    expect(hashOtc("654321", salt)).toBe(hashOtc("654321", salt));
  });

  it("different inputs produce different hashes", () => {
    const salt = generateOtcSalt();
    expect(hashOtc("123456", salt)).not.toBe(hashOtc("654321", salt));
  });

  it("different salts produce different hashes", () => {
    const salt1 = generateOtcSalt();
    const salt2 = generateOtcSalt();
    expect(hashOtc("123456", salt1)).not.toBe(hashOtc("123456", salt2));
  });
});

describe("verifyOtc", () => {
  it("returns true for matching OTC", () => {
    const otc = "123456";
    const salt = generateOtcSalt();
    const hash = hashOtc(otc, salt);
    expect(verifyOtc(otc, hash, salt)).toBe(true);
  });

  it("returns false for non-matching OTC", () => {
    const salt = generateOtcSalt();
    const hash = hashOtc("123456", salt);
    expect(verifyOtc("654321", hash, salt)).toBe(false);
  });

  it("works with generated codes", () => {
    const otc = generateOtc();
    const salt = generateOtcSalt();
    const hash = hashOtc(otc, salt);
    expect(verifyOtc(otc, hash, salt)).toBe(true);
    expect(verifyOtc("000000", hash, salt)).toBe(false);
  });
});
