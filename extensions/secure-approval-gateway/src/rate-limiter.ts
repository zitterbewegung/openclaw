export type RateLimiterConfig = {
  maxPendingRequests: number;
  maxRequestsPerMinute: number;
  cooldownAfterDenyMs: number;
};

export type RateLimitCheck = { allowed: true } | { allowed: false; reason: string };

export class RateLimiter {
  private readonly config: RateLimiterConfig;
  private pendingCount = 0;
  private readonly requestTimestamps: number[] = [];
  private lastDenyAt = 0;
  private readonly usedOtcHashes = new Map<string, number>();

  constructor(config: RateLimiterConfig) {
    this.config = config;
  }

  check(now: number): RateLimitCheck {
    // Post-deny cooldown
    if (this.lastDenyAt > 0 && now - this.lastDenyAt < this.config.cooldownAfterDenyMs) {
      const remainingMs = this.config.cooldownAfterDenyMs - (now - this.lastDenyAt);
      return { allowed: false, reason: `Cooldown active: ${remainingMs}ms remaining after denial` };
    }

    // Max pending
    if (this.pendingCount >= this.config.maxPendingRequests) {
      return {
        allowed: false,
        reason: `Max pending requests reached (${this.config.maxPendingRequests})`,
      };
    }

    // Sliding window rate limit
    this.pruneTimestamps(now);
    if (this.requestTimestamps.length >= this.config.maxRequestsPerMinute) {
      return {
        allowed: false,
        reason: `Rate limit exceeded (${this.config.maxRequestsPerMinute}/min)`,
      };
    }

    return { allowed: true };
  }

  recordRequest(now: number): void {
    this.pendingCount++;
    this.requestTimestamps.push(now);
  }

  recordResolved(denied: boolean, now: number): void {
    this.pendingCount = Math.max(0, this.pendingCount - 1);
    if (denied) {
      this.lastDenyAt = now;
    }
  }

  /** Track a used OTC hash to prevent replay. Returns true if already used. */
  isReplay(otcHash: string): boolean {
    return this.usedOtcHashes.has(otcHash);
  }

  markOtcUsed(otcHash: string, expiresAt: number): void {
    this.usedOtcHashes.set(otcHash, expiresAt);
  }

  /** Purge expired OTCs from the replay set. */
  purgeExpiredOtcs(now: number): void {
    for (const [hash, expiresAt] of this.usedOtcHashes) {
      if (now > expiresAt) {
        this.usedOtcHashes.delete(hash);
      }
    }
  }

  get stats() {
    return {
      pending: this.pendingCount,
      recentRequests: this.requestTimestamps.length,
      trackedOtcs: this.usedOtcHashes.size,
    };
  }

  private pruneTimestamps(now: number): void {
    const cutoff = now - 60_000;
    while (this.requestTimestamps.length > 0 && this.requestTimestamps[0]! < cutoff) {
      this.requestTimestamps.shift();
    }
  }
}
