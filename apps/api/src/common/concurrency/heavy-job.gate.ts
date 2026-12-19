/**
 * @file heavy-job.gate.ts
 * @module common/concurrency
 *
 * Per-tenant and per-process limit on heavy requests (SECURITY_PLAN A4, ADR-045): the report
 * export, the audit export, the on-demand integrity check and the user import each read or write
 * thousands of rows and hold a DB connection for seconds. Run together they starve the small DB
 * pool and the 2 vCPUs that check-ins and logins need. So:
 *   - at most ONE run per tenant per job kind (a double click or a script can't stack them);
 *   - at most {@link HEAVY_JOBS_MAX_TOTAL} heavy runs in the whole process.
 * Otherwise the request is refused at once with `429 BUSY_TRY_LATER` and
 * `details.retryAfterSeconds` (the error filter turns it into a Retry-After header). This is a
 * capacity refusal, not an attack signal, so it is logged but not audited. Existing limits stay
 * (e.g. the integrity check's 3/min per tenant). In-process state: one API process (§12).
 */
import { Global, HttpStatus, Injectable, Logger, Module } from '@nestjs/common';
import { RequestContext } from '../context/request-context.js';
import { AppException } from '../errors/app.exception.js';
import { GateBusyError, KeyedJobGate } from './concurrency-gate.js';

/** Heavy request kinds limited by {@link HeavyJobGate}. */
export type HeavyJobKind = 'REPORT_EXPORT' | 'AUDIT_EXPORT' | 'AUDIT_VERIFY' | 'USER_IMPORT';

/** Heavy runs allowed at once in the process. */
export const HEAVY_JOBS_MAX_TOTAL = 2;
/** Suggested wait sent with a refusal. */
export const HEAVY_JOBS_RETRY_AFTER_SECONDS = 10;

/** Injectable wrapper of a process-wide {@link KeyedJobGate}. */
@Injectable()
export class HeavyJobGate {
  private readonly log = new Logger(HeavyJobGate.name);
  private readonly gate = new KeyedJobGate(HEAVY_JOBS_MAX_TOTAL, HEAVY_JOBS_RETRY_AFTER_SECONDS);

  /** @returns Heavy runs in progress (for tests). */
  get activeCount(): number {
    return this.gate.activeCount;
  }

  /**
   * Runs a heavy job for the current tenant if capacity allows.
   *
   * @param kind - Job kind (one run per tenant per kind).
   * @param fn   - The job; its slot is released when it settles, also on error.
   * @returns What `fn` returns.
   * @throws AppException 429 BUSY_TRY_LATER when the tenant already runs this kind or the process
   *         is at its cap; whatever `fn` throws.
   */
  async run<T>(kind: HeavyJobKind, fn: () => Promise<T>): Promise<T> {
    const tenantId = RequestContext.requireTenantId();
    try {
      return await this.gate.run(`${tenantId}:${kind}`, fn);
    } catch (err) {
      if (!(err instanceof GateBusyError)) throw err;
      this.log.warn(`Heavy job ${kind} refused: already running or process busy`);
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        'BUSY_TRY_LATER',
        'This is already running, or the server is busy. Please try again in a few seconds.',
        { retryAfterSeconds: err.retryAfterSeconds },
      );
    }
  }
}

/** Global module providing the one {@link HeavyJobGate} of the process. */
@Global()
@Module({ providers: [HeavyJobGate], exports: [HeavyJobGate] })
export class HeavyJobModule {}
