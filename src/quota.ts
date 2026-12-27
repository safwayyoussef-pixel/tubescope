export type Bucket = 'search' | 'general';

export class QuotaError extends Error {}

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' });

/** YouTube resets quota at midnight Pacific Time. */
export function pacificDay(date: Date): string {
  return dayFormat.format(date);
}

export function nextReset(from: Date): Date {
  const today = pacificDay(from);
  let low = from.getTime();
  let high = low + 26 * 3_600_000;
  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2);
    if (pacificDay(new Date(mid)) === today) low = mid;
    else high = mid;
  }
  return new Date(Math.round(high / 60_000) * 60_000);
}

export class QuotaTracker {
  private day: string;
  private used: Record<Bucket, number> = { search: 0, general: 0 };

  constructor(private limits: Record<Bucket, number>, private now: () => Date = () => new Date()) {
    this.day = pacificDay(now());
  }

  private roll(): void {
    const today = pacificDay(this.now());
    if (today !== this.day) {
      this.day = today;
      this.used = { search: 0, general: 0 };
    }
  }

  /** Call before every API request. Every request costs 1, including failed ones. */
  spend(bucket: Bucket): void {
    this.roll();
    if (this.used[bucket] >= this.limits[bucket]) {
      const what = bucket === 'search' ? 'search calls' : 'API units';
      throw new QuotaError(`Daily YouTube ${what} are used up. They reset at ${nextReset(this.now()).toISOString()} (midnight Pacific).`);
    }
    this.used[bucket]++;
  }

  markExhausted(bucket: Bucket): void {
    this.roll();
    this.used[bucket] = Math.max(this.used[bucket], this.limits[bucket]);
  }

  status() {
    this.roll();
    const row = (b: Bucket) => ({ used: this.used[b], limit: this.limits[b], remaining: Math.max(0, this.limits[b] - this.used[b]) });
    return {
      search_calls: row('search'),
      other_units: row('general'),
      resets_at: nextReset(this.now()).toISOString(),
    };
  }
}
