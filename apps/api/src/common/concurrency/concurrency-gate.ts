/**
 * @file concurrency-gate.ts
 * @module common/concurrency
 *
 * In-process limits on expensive work (SECURITY_PLAN A2, A4). The API is ONE process on a shared
 * 2 GB / 2 vCPU server (SYSTEM_DESIGN §12), so a burst of photo decodes or exports must queue or
 * be refused instead of exhausting RAM and the 4-thread libuv pool that logins also need.
 *
 *   - {@link ConcurrencyGate}: at most `maxActive` jobs at once, a bounded FIFO wait queue with a
 *     timeout, {@link GateBusyError} when the queue is full or the wait times out. Used for photo
 *     normalisation (sharp), where a short wait is better than an error at the gate.
 *   - {@link KeyedJobGate}: refuses at once (no queue) when the same key is already running or
 *     the process-wide cap is reached. Used for heavy per-tenant jobs (exports, verify, import).
 *
 * Both hold only counters and a bounded queue, so they cannot be used to exhaust memory.
 */

/** Thrown when a gate cannot start a job now (queue full, wait timed out, or key busy). */
export class GateBusyError extends Error {
  /** @param retryAfterSeconds - Suggested wait before trying again. */
  constructor(readonly retryAfterSeconds: number) {
    super('Too many jobs are running; try again shortly');
    this.name = 'GateBusyError';
  }
}

/** One queued waiter of a {@link ConcurrencyGate}. */
interface Waiter {
  grant: () => void;
  timer: NodeJS.Timeout;
}

/** At most `maxActive` concurrent jobs, with a bounded wait queue. */
export class ConcurrencyGate {
  private active = 0;
  private readonly waiting: Waiter[] = [];

  /**
   * @param maxActive      - Jobs that may run at the same time.
   * @param maxQueued      - Jobs that may wait for a slot; more are refused at once.
   * @param queueTimeoutMs - Longest wait for a slot before {@link GateBusyError}.
   */
  constructor(
    readonly maxActive: number,
    readonly maxQueued: number,
    readonly queueTimeoutMs: number,
  ) {}

  /** @returns Jobs running now. */
  get activeCount(): number {
    return this.active;
  }

  /** @returns Jobs waiting for a slot. */
  get queuedCount(): number {
    return this.waiting.length;
  }

  /**
   * Runs `fn` when a slot is free. The slot is released when `fn` settles, also on error.
   *
   * @param fn - The job.
   * @returns What `fn` returns.
   * @throws GateBusyError when the queue is full or the wait times out; whatever `fn` throws.
   */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.maxActive) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting.length >= this.maxQueued) {
      return Promise.reject(new GateBusyError(Math.ceil(this.queueTimeoutMs / 1000)));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const i = this.waiting.indexOf(waiter);
          if (i >= 0) this.waiting.splice(i, 1);
          reject(new GateBusyError(Math.ceil(this.queueTimeoutMs / 1000)));
        }, this.queueTimeoutMs),
      };
      // A pending wait must not keep the process alive on shutdown.
      waiter.timer.unref();
      this.waiting.push(waiter);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    // Hand the slot straight to the next waiter (active stays the same), so a new caller
    // arriving between release and grant cannot jump the queue.
    if (next) next.grant();
    else this.active--;
  }
}

/**
 * Refuse-at-once gate for heavy jobs: one run per key (e.g. `tenant:REPORT_EXPORT`) and at most
 * `maxTotal` runs in the process. Keys live only while their job runs (≤ maxTotal entries).
 */
export class KeyedJobGate {
  private readonly running = new Set<string>();

  /**
   * @param maxTotal          - Heavy jobs allowed at once in the process.
   * @param retryAfterSeconds - Suggested wait sent with a refusal.
   */
  constructor(
    readonly maxTotal: number,
    readonly retryAfterSeconds: number,
  ) {}

  /** @returns Jobs running now. */
  get activeCount(): number {
    return this.running.size;
  }

  /**
   * Runs `fn` if `key` is not running and the process cap is not reached.
   *
   * @param key - What must not run twice at once (tenant + job kind).
   * @param fn  - The job.
   * @returns What `fn` returns.
   * @throws GateBusyError at once when busy; whatever `fn` throws (the slot is still released).
   */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.running.has(key) || this.running.size >= this.maxTotal) {
      throw new GateBusyError(this.retryAfterSeconds);
    }
    this.running.add(key);
    try {
      return await fn();
    } finally {
      this.running.delete(key);
    }
  }
}
