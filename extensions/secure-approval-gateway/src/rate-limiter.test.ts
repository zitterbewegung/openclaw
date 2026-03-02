import { describe, expect, it } from "vitest";
import { RateLimiter } from "./rate-limiter.js";

const DEFAULT_CONFIG = {
  maxPendingRequests: 3,
  maxRequestsPerMinute: 5,
  cooldownAfterDenyMs: 10_000,
};

describe("RateLimiter", () => {
  it("allows requests under limits", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    const check = rl.check(1000);
    expect(check.allowed).toBe(true);
  });

  it("blocks when max pending reached", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.recordRequest(1000);
    rl.recordRequest(1100);
    rl.recordRequest(1200);
    const check = rl.check(1300);
    expect(check.allowed).toBe(false);
    expect((check as { reason: string }).reason).toContain("Max pending");
  });

  it("unblocks after pending resolved", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.recordRequest(1000);
    rl.recordRequest(1100);
    rl.recordRequest(1200);
    rl.recordResolved(false, 1300);
    const check = rl.check(1400);
    expect(check.allowed).toBe(true);
  });

  it("blocks when rate limit exceeded", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    for (let i = 0; i < 5; i++) {
      rl.recordRequest(1000 + i * 100);
    }
    // Resolve all to avoid pending limit
    for (let i = 0; i < 5; i++) {
      rl.recordResolved(false, 1500);
    }
    const check = rl.check(1600);
    expect(check.allowed).toBe(false);
    expect((check as { reason: string }).reason).toContain("Rate limit");
  });

  it("rate limit resets after window", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    for (let i = 0; i < 5; i++) {
      rl.recordRequest(1000);
      rl.recordResolved(false, 1000);
    }
    // 61 seconds later
    const check = rl.check(62_000);
    expect(check.allowed).toBe(true);
  });

  it("enforces cooldown after denial", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.recordRequest(1000);
    rl.recordResolved(true, 2000); // denied
    const check = rl.check(5000); // within 10s cooldown
    expect(check.allowed).toBe(false);
    expect((check as { reason: string }).reason).toContain("Cooldown");
  });

  it("cooldown expires", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.recordRequest(1000);
    rl.recordResolved(true, 2000);
    const check = rl.check(13_000); // after 10s cooldown
    expect(check.allowed).toBe(true);
  });

  it("detects replay", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    expect(rl.isReplay("hash1")).toBe(false);
    rl.markOtcUsed("hash1", 5000);
    expect(rl.isReplay("hash1")).toBe(true);
  });

  it("purges expired OTCs", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.markOtcUsed("hash1", 5000);
    rl.markOtcUsed("hash2", 10000);
    rl.purgeExpiredOtcs(7000);
    expect(rl.isReplay("hash1")).toBe(false);
    expect(rl.isReplay("hash2")).toBe(true);
  });

  it("reports stats", () => {
    const rl = new RateLimiter(DEFAULT_CONFIG);
    rl.recordRequest(1000);
    rl.markOtcUsed("hash1", 5000);
    const stats = rl.stats;
    expect(stats.pending).toBe(1);
    expect(stats.trackedOtcs).toBe(1);
  });
});
