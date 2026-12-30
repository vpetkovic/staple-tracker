import type { RateLimiter } from "./env.js";

/** Windows start on first use. Insertion order is expiry order, so idle keys leave in one pass. */
export class WindowLimiter implements RateLimiter {
  private readonly counters = new Map<string, { expires: number; count: number }>();

  constructor(private readonly capacity = 100_000) {}

  get size(): number {
    return this.counters.size;
  }

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const now = Date.now();
    for (const [name, counter] of this.counters) {
      if (counter.expires > now) break;
      this.counters.delete(name);
    }
    let counter = this.counters.get(key);
    if (!counter) {
      if (this.size >= this.capacity) this.counters.delete(this.counters.keys().next().value!);
      counter = { expires: now + 60_000, count: 0 };
      this.counters.set(key, counter);
    }
    return { success: ++counter.count <= 120 };
  }
}
