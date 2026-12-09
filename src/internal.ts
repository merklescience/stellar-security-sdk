import { RateLimitError } from "./errors.js";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface RateLimitWindow {
  limit: number;
  windowMs: number;
}

/** Published default quotas: 100/min, 1,000/hour, 10,000/day. */
export const DEFAULT_RATE_LIMITS: RateLimitWindow[] = [
  { limit: 100, windowMs: 60_000 },
  { limit: 1_000, windowMs: 3_600_000 },
  { limit: 10_000, windowMs: 86_400_000 },
];

/**
 * Client-side sliding-window limiter so a busy wallet backend queues briefly
 * instead of burning its quota and getting 429s.
 */
export class SlidingWindowLimiter {
  private stamps: number[] = [];
  private readonly maxWindow: number;
  constructor(
    private readonly windows: RateLimitWindow[],
    private readonly maxQueueMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.maxWindow = Math.max(0, ...windows.map((w) => w.windowMs));
  }

  /** Milliseconds until a slot is free (0 = free now). */
  waitTime(): number {
    const t = this.now();
    while (this.stamps.length && this.stamps[0]! <= t - this.maxWindow) this.stamps.shift();
    let wait = 0;
    for (const w of this.windows) {
      const inWindow = this.stamps.filter((s) => s > t - w.windowMs);
      if (inWindow.length >= w.limit) {
        const oldest = inWindow[inWindow.length - w.limit]!;
        wait = Math.max(wait, oldest + w.windowMs - t);
      }
    }
    return wait;
  }

  async acquire(): Promise<void> {
    for (;;) {
      const wait = this.waitTime();
      if (wait === 0) {
        this.stamps.push(this.now());
        return;
      }
      if (wait > this.maxQueueMs) {
        throw new RateLimitError(
          `Local rate limit reached; next slot in ${Math.ceil(wait / 1000)}s`,
          wait,
        );
      }
      await sleep(wait);
    }
  }
}

/** Small TTL cache with max size (oldest-first eviction). */
export class TtlCache<V> {
  private map = new Map<string, { v: V; exp: number }>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 5_000,
    private readonly now: () => number = Date.now,
  ) {}
  get(k: string): V | undefined {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (e.exp <= this.now()) {
      this.map.delete(k);
      return undefined;
    }
    return e.v;
  }
  set(k: string, v: V): void {
    if (this.ttlMs <= 0) return;
    this.map.delete(k);
    this.map.set(k, { v, exp: this.now() + this.ttlMs });
    while (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value!);
  }
  delete(k: string): void {
    this.map.delete(k);
  }
  deleteWhere(pred: (key: string) => boolean): void {
    for (const k of [...this.map.keys()]) if (pred(k)) this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
