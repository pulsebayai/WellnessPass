// Per-IP budget pacer for pin-login / pin-change calls (02 plan T-2, P-10; issue #5 / PR #15).
// Every pin-login call made by a test (directly, or via the web console's server action) goes through
// `take()`. The pacer keeps this process under the server's 60/min fixed window:
//   - at most `perMinute` (40) calls in any rolling 60 s, and at most `burst` (20) in any rolling 5 s;
//   - before a file's first call, `prepare(planned)` reads the bucket's open window (service key, local + dev
//     only) and, when count + planned > `ceiling` (55), waits until window_start + 61 s;
//   - without a reader (staging: no service key) it counts only its own calls;
//   - a 429 is a test failure naming the bucket (`rateLimited()`), never retried into a pass.
// Runtime-agnostic (no Node/Deno imports) so the Deno copy in supabase/tests/functions/test-utils/ can match it.

export type OpenWindow = { count: number; windowStart: Date };
/** Returns the busiest open window for the bucket, or null when none is open / it cannot be read. */
export type WindowReader = () => Promise<OpenWindow | null>;

export type IpBudgetOptions = {
  /** Bucket label used in messages, e.g. 'pin-login:<runner IP>'. */
  bucket: string;
  perMinute?: number;
  burst?: number;
  burstWindowMs?: number;
  ceiling?: number;
  serverWindowMs?: number;
  readWindow?: WindowReader;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const MINUTE = 60_000;

export class IpBudget {
  readonly bucket: string;
  readonly perMinute: number;
  readonly burst: number;
  readonly ceiling: number;
  private readonly burstWindowMs: number;
  private readonly serverWindowMs: number;
  private readonly readWindow?: WindowReader;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly calls: number[] = [];

  constructor(o: IpBudgetOptions) {
    this.bucket = o.bucket;
    this.perMinute = o.perMinute ?? 40;
    this.burst = o.burst ?? 20;
    this.burstWindowMs = o.burstWindowMs ?? 5_000;
    this.ceiling = o.ceiling ?? 55;
    this.serverWindowMs = o.serverWindowMs ?? MINUTE;
    this.readWindow = o.readWindow;
    this.now = o.now ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (this.burst > this.perMinute) throw new Error('ip-budget: burst must not exceed perMinute');
  }

  /** Calls this process made in the last `ms`. */
  private recent(ms: number): number[] {
    const since = this.now() - ms;
    return this.calls.filter((t) => t > since);
  }

  /**
   * Call once before a file's first pin-login call with the number of calls it plans to make.
   * Waits for the server window to roll over when the bucket is too full for the plan.
   */
  async prepare(planned: number): Promise<void> {
    let open: OpenWindow | null = null;
    if (this.readWindow) {
      open = await this.readWindow();
    } else {
      const own = this.recent(this.serverWindowMs);
      open = own.length ? { count: own.length, windowStart: new Date(own[0]!) } : null;
    }
    if (!open) return;
    const closesAt = open.windowStart.getTime() + this.serverWindowMs;
    if (closesAt <= this.now()) return; // window already over
    if (open.count + planned > this.ceiling) {
      await this.sleep(Math.max(0, closesAt + 1_000 - this.now())); // window_start + 61 s
    }
  }

  /** Waits until one more call fits under perMinute and burst, then records it. */
  async take(): Promise<void> {
    for (;;) {
      const minute = this.recent(MINUTE);
      const burst = this.recent(this.burstWindowMs);
      let waitMs = 0;
      if (minute.length >= this.perMinute) waitMs = Math.max(waitMs, minute[0]! + MINUTE - this.now() + 1);
      if (burst.length >= this.burst) waitMs = Math.max(waitMs, burst[0]! + this.burstWindowMs - this.now() + 1);
      if (waitMs <= 0) break;
      await this.sleep(waitMs);
    }
    this.calls.push(this.now());
  }

  /** Error to throw when the server answered 429: fails the test, naming the bucket. */
  rateLimited(context = ''): Error {
    const used = this.recent(MINUTE).length;
    return new Error(
      `ip-budget: 429 rate_limited on bucket ${this.bucket}${context ? ` (${context})` : ''}; ` +
        `${used} call(s) from this process in the last minute. Not retried.`,
    );
  }
}
