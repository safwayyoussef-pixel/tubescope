/** Small in-memory TTL cache. Identical requests that arrive together share one load. */
export class TtlCache {
  private items = new Map<string, { value: unknown; expires: number }>();
  private pending = new Map<string, Promise<unknown>>();
  hits = 0;
  misses = 0;

  constructor(private maxEntries = 3000, private now: () => number = Date.now) {}

  get<T>(key: string): T | undefined {
    const item = this.items.get(key);
    if (!item) return undefined;
    if (item.expires <= this.now()) {
      this.items.delete(key);
      return undefined;
    }
    this.hits++;
    return item.value as T;
  }

  set(key: string, value: unknown, ttlMs: number): void {
    this.items.delete(key);
    this.items.set(key, { value, expires: this.now() + ttlMs });
    while (this.items.size > this.maxEntries) this.items.delete(this.items.keys().next().value!);
  }

  async getOrLoad<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) return cached;
    const running = this.pending.get(key);
    if (running) return running as Promise<T>;
    this.misses++;
    const promise = load()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }

  stats() {
    return { entries: this.items.size, hits: this.hits, misses: this.misses };
  }
}
