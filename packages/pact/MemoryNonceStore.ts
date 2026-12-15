/**
 * @module
 * In-process default for HMAC nonce replay protection, used when the
 * `claimNonce` hook is absent. It protects a single process; replicas
 * need the hook.
 */

/** Most live nonces remembered before the oldest is forgotten early. */
const MAX_ENTRIES = 100_000;

/** Per-key nonces with their expiry, bounded by {@link MAX_ENTRIES}. */
export class MemoryNonceStore {
  private readonly __expiry = new Map<string, number>();

  /** Record `nonce` for `keyId` for `ttl` seconds; false while it is live. */
  public claim(keyId: string, nonce: string, ttl: number): boolean {
    const key = JSON.stringify([keyId, nonce]);
    const now = Date.now();
    const until = this.__expiry.get(key);
    if (until !== undefined && until > now) return false;
    this.__expiry.delete(key);
    this.__expiry.set(key, now + ttl * 1000);
    // Sweep expired head entries first; if mixed TTLs leave expired entries
    // behind a long-TTL head when over capacity, sweep all expired entries
    // before evicting any live entry.
    for (const [entry, expires] of this.__expiry) {
      if (expires > now) break;
      this.__expiry.delete(entry);
    }
    if (this.__expiry.size > MAX_ENTRIES) {
      for (const [entry, expires] of this.__expiry) {
        if (expires <= now) this.__expiry.delete(entry);
      }
      for (const entry of this.__expiry.keys()) {
        if (this.__expiry.size <= MAX_ENTRIES) break;
        this.__expiry.delete(entry);
      }
    }
    return true;
  }
}
