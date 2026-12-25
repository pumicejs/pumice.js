import type { IdempotencyRecord, IdempotencyStore } from "./types.js";

/** How often expired records are swept out, at most. */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * In-process idempotency store backed by a `Map`.
 *
 * For one process only: another one doesn't know its keys, and a restart
 * forgets them. Expired records are dropped on access and by a sweep that runs
 * with a later call, so no timer is scheduled.
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<
    string,
    { record: IdempotencyRecord; expiresAt: number }
  >();
  private lastSweepAt = Date.now();

  public async claim(
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ): Promise<IdempotencyRecord | undefined> {
    const now = Date.now();
    this.maybeSweep(now);
    const existing = this.entries.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.record;
    }
    this.entries.set(key, { record, expiresAt: now + ttlMs });
    return undefined;
  }

  public async complete(
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ): Promise<void> {
    if (this.entries.get(key)?.record.attempt === record.attempt) {
      this.entries.set(key, { record, expiresAt: Date.now() + ttlMs });
    }
  }

  public async release(key: string, attempt: string): Promise<void> {
    if (this.entries.get(key)?.record.attempt === attempt) {
      this.entries.delete(key);
    }
  }

  private maybeSweep(now: number): void {
    if (now - this.lastSweepAt < SWEEP_INTERVAL_MS) {
      return;
    }
    this.lastSweepAt = now;
    for (const [key, { expiresAt }] of this.entries) {
      if (expiresAt <= now) {
        this.entries.delete(key);
      }
    }
  }
}
