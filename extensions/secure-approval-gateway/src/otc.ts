import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const OTC_MIN = 100_000;
const OTC_MAX = 999_999;
const SALT_LENGTH = 16;

/** Generate a cryptographically random 6-digit one-time code. */
export function generateOtc(): string {
  return String(randomInt(OTC_MIN, OTC_MAX + 1));
}

/** Generate a random salt for OTC hashing. */
export function generateOtcSalt(): string {
  return randomBytes(SALT_LENGTH).toString("hex");
}

/** Compute HMAC-SHA256 of an OTC with a per-request salt. */
export function hashOtc(otc: string, salt: string): string {
  return createHmac("sha256", Buffer.from(salt, "hex")).update(otc, "utf8").digest("hex");
}

/** Constant-time comparison of an OTC against a stored HMAC hash. */
export function verifyOtc(candidateOtc: string, storedHash: string, salt: string): boolean {
  const candidateHash = hashOtc(candidateOtc, salt);
  const a = Buffer.from(candidateHash, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
