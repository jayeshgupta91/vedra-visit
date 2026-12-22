/**
 * @file auth.service.ts
 * @module auth
 *
 * Sessions (ROADMAP §3.1, SYSTEM_DESIGN §10): password login with an email OR a mobile number
 * (ADR-041; PIN login was removed), refresh-token rotation with reuse detection, logout. Every
 * outcome is audited (§11.1 `AUTH` / `SECURITY`).
 *
 * Tenancy before login: `POST /auth/login` usually carries no tenant, so the account is first
 * looked up across tenants by its email or mobile (ADR-015, ADR-041; both are unique per tenant
 * only); refresh identifies the tenant by the token hash. Those pre-authentication lookups use the base PrismaService with an explicit
 * `tenantId` in every write. Once the user is identified, the tenant and actor go into the
 * RequestContext and the session is created through the tenant-scoped client.
 *
 * Error responses never say which part of the credentials was wrong (401 INVALID_CREDENTIALS).
 *
 * Wrong passwords (SECURITY_PLAN A6, ADR-047): no account lock any more, a growing delay instead
 * (lockout.ts): 429 LOGIN_DELAYED while the wait runs, except for a client that has not tried
 * this sign-in without success (the real guard at the gate is never locked out by someone else).
 * Session lifetime (A13): a session ends `auth.sessionMaxDays` after the password was entered,
 * however often it is refreshed (`refresh_tokens.session_started_at`).
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ActorType,
  type AuthTokenResponse,
  ErrorCode,
  isEmailLogin,
  type LoginRequest,
  Outcome,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { BoundedDedupe } from '../../common/rate-limit/bounded-dedupe.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigService } from '../config/config.service.js';
import { type UserWithAccess, UsersService, userAuditLabel } from '../users/users.service.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  type LockoutPolicy,
  type LoginMethod,
} from './auth.constants.js';
import { PasswordHasher, RefreshTokenCrypto } from './credentials.js';
import {
  LOGIN_FAILURES,
  backoffSeconds,
  delayRemainingSeconds,
  isLocked,
  loginFailureKey,
} from './lockout.js';

/** Claims of an Entry Gate access token. */
export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Tenant id. */
  tid: string;
  /** Role code at issue time (informational; permissions are re-read per request). */
  rol: string;
  /** Session = refresh-token family id; lets logout/reuse revoke live access tokens too. */
  sid: string;
}

/** Result of a successful login or refresh: the response body plus the cookie to set. */
export interface IssuedSession {
  response: AuthTokenResponse;
  /** Raw refresh token for the `eg_refresh` cookie (never logged or stored). */
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** Fields of a user needed to check credentials. */
interface LoginCandidate {
  id: string;
  tenantId: string;
  passwordHash: string | null;
  lockedUntil: Date | null;
  employeeCode: string | null;
  role: { code: string };
}

const CANDIDATE_SELECT = {
  id: true,
  tenantId: true,
  passwordHash: true,
  lockedUntil: true,
  employeeCode: true,
  role: { select: { code: true } },
} as const;

/**
 * Most accounts one email or mobile can match across tenants before we stop looking. Each candidate costs
 * an argon2 verification in the ambiguous case, so this bounds the work an attacker can cause.
 */
const MAX_EMAIL_CANDIDATES = 5;

/** One DENIED audit row per account per this window for attempts refused during the wait (A6). */
const DELAYED_AUDIT_DEDUPE_MS = 10 * 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Outcome of reserving a login attempt ({@link AuthService.reserveAttempt}). */
type AttemptSlot =
  /** Counted: `attempt` is its number; `nextTryAt` the wait it set (or an older one), if any. */
  | { attempt: number; nextTryAt: Date | null; delayedUntil: null }
  /** Refused without counting: the account's wait runs until `delayedUntil`. */
  | { attempt: 0; nextTryAt: null; delayedUntil: Date };

/** Who is trying: the registry key of (identifier, client IP) and whether it is clean (A6). */
interface LoginClient {
  key: string;
  /** True when this client has not tried this sign-in without success: it may try while delayed. */
  clean: boolean;
}

/** Raised inside a rotation transaction when another request rotated the token first. */
class RotationConflict extends Error {}

/** Login, refresh, logout. */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  /**
   * @param prisma  - Base client, only for the pre-authentication lookups described above.
   * @param db      - Tenant-scoped client for everything after the tenant is known.
   * @param audit   - Audit trail.
   * @param users   - User loading and the AuthUser payload.
   * @param hasher  - argon2id verify.
   * @param tokens  - Refresh token generation/hashing.
   * @param jwt     - Access token signing (configured in AuthModule).
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: RefreshTokenCrypto,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  /** Suppresses repeated DENIED rows for attempts refused during the wait (bounded map). */
  private readonly delayedDedupe = new BoundedDedupe();

  /**
   * The tenant's growing-delay policy (`auth.lockout.maxAttempts`, `auth.lockout.maxDelayMinutes`;
   * defaults 5 / 5). Resolved with an explicit tenant because login runs before authentication.
   */
  private async lockoutPolicy(tenantId: string): Promise<LockoutPolicy> {
    const [maxAttempts, maxDelayMinutes] = await Promise.all([
      this.config.resolve('auth.lockout.maxAttempts', { tenantId }),
      this.config.resolve('auth.lockout.maxDelayMinutes', { tenantId }),
    ]);
    return { maxAttempts, maxDelayMinutes };
  }

  /**
   * Session lengths for a user: `auth.sessionDays` (sliding, default 7) and
   * `auth.sessionMaxDays` (absolute since the password was entered, default 30; the seed and the
   * `session_max_age` migration give the GUARD role 90). Both keys have a ROLE scope: resolved
   * for the user's single role, falling back to the tenant value or the default.
   *
   * @param tenantId - Explicit tenant (login runs before the request has a principal).
   * @param roleCode - The user's role code (a user has exactly one role).
   */
  private async sessionLimits(
    tenantId: string,
    roleCode: string,
  ): Promise<{ days: number; maxDays: number }> {
    // Explicit scope with the role and no site/gate: the session belongs to the user, not to
    // the device, so a gate or site override must never change it (the keys have no such scope).
    const [days, maxDays] = await Promise.all([
      this.config.resolve('auth.sessionDays', { tenantId, roleCode }),
      this.config.resolve('auth.sessionMaxDays', { tenantId, roleCode }),
    ]);
    return { days, maxDays };
  }

  /**
   * Expiry of a new refresh token: now + `auth.sessionDays` (sliding: each rotation issues a
   * token valid this long again), but never after the session's absolute end (A13), so the
   * cookie itself dies then. Used by the login and by every refresh rotation.
   *
   * @param limits           - {@link sessionLimits}.
   * @param now              - Clock.
   * @param sessionStartedAt - When the password was entered.
   */
  private refreshExpiry(
    limits: { days: number; maxDays: number },
    now: Date,
    sessionStartedAt: Date,
  ): Date {
    const sliding = now.getTime() + limits.days * DAY_MS;
    const absolute = sessionStartedAt.getTime() + limits.maxDays * DAY_MS;
    return new Date(Math.min(sliding, absolute));
  }

  /**
   * `POST /auth/login`: (email OR mobile) + password.
   *
   * @param dto - Validated body: `login` is a lower-cased email or 10 mobile digits; optional
   *              tenantSlug (only needed after 409 TENANT_REQUIRED).
   * @returns The new session.
   * @throws 401 INVALID_CREDENTIALS, 409 TENANT_REQUIRED, 429 LOGIN_DELAYED (A6).
   */
  async passwordLogin(dto: LoginRequest): Promise<IssuedSession> {
    const identifier: Prisma.UserWhereInput = isEmailLogin(dto.login)
      ? { email: dto.login }
      : { phone: dto.login };
    // Cross-tenant by design (ADR-015, ADR-041): email and mobile are unique per tenant only
    // and the request usually has no tenant. Only active users of active tenants are candidates.
    const candidates: LoginCandidate[] = await this.prisma.user.findMany({
      where: {
        ...identifier,
        isActive: true,
        tenant: { status: 'ACTIVE', ...(dto.tenantSlug ? { slug: dto.tenantSlug } : {}) },
      },
      select: CANDIDATE_SELECT,
      orderBy: { id: 'asc' },
      take: MAX_EMAIL_CANDIDATES,
    });

    const [only] = candidates;
    if (candidates.length === 0 || !only) {
      // Same argon2 cost as a real check, so timing does not reveal unknown accounts.
      await this.hasher.verify(null, dto.password);
      // No tenant, so no audit chain to write to (ADR-016); the log line has no identifier.
      this.logger.warn('Password login failed: no active account for the email or mobile');
      throw invalidCredentials();
    }
    // A6: is this client clean for this sign-in? Read and marked in one synchronous step (no
    // await in between), so of a parallel burst from one address only the first is clean.
    const key = loginFailureKey(dto.login, RequestContext.get().ip);
    const nowMs = Date.now();
    const client: LoginClient = { key, clean: LOGIN_FAILURES.isClean(key, nowMs) };
    LOGIN_FAILURES.recordAttempt(key, nowMs);
    if (candidates.length === 1) return this.authenticate(only, dto.password, client);
    return this.ambiguousLogin(candidates, dto.password, client);
  }

  /**
   * `POST /auth/refresh`: rotates the refresh token and issues a new access token.
   * Presenting a token that was already rotated is treated as theft (the whole family is
   * revoked and `SECURITY.REFRESH_TOKEN_REUSED` is recorded), except when the token's successor
   * was never used (ADR-019, ADR-058): then that same successor is handed out again, however long
   * ago the rotation was, so a lost response (mobile data) or two tabs refreshing at once don't
   * log the user out.
   *
   * @param raw - Raw token from the `eg_refresh` cookie.
   * @returns The new session (same family).
   * @throws 401 UNAUTHENTICATED for a missing, unknown, expired, revoked or reused token.
   */
  async refresh(raw: string | undefined): Promise<IssuedSession> {
    if (!raw) throw sessionExpired();
    const now = new Date();
    // Cross-tenant by design: the cookie is the only credential; its hash is globally unique.
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hash(raw) },
    });
    if (!token) throw sessionExpired();
    RequestContext.setTenant(token.tenantId);

    if (token.revokedAt) {
      // Revoked by rotation (replaced) = replay: grace or reuse. Revoked by logout/admin = just
      // expired.
      if (token.replacedById) return this.replayRotated(raw, token, now);
      throw sessionExpired();
    }
    if (token.expiresAt.getTime() <= now.getTime()) throw sessionExpired();

    const user = await this.users.findActiveWithAccess(token.userId);
    if (!user) {
      await this.revokeFamily(token.familyId, token.userId, 'USER_INACTIVE', now);
      throw sessionExpired();
    }
    const limits = await this.sessionLimits(token.tenantId, user.role.code);
    // A13: the absolute lifetime counts from the password, not from the last refresh. Normally
    // the cookie has already expired by then (refreshExpiry); this catches tokens issued before
    // an admin shortened `auth.sessionMaxDays`. Audited once (only when something is revoked).
    if (token.sessionStartedAt.getTime() + limits.maxDays * DAY_MS <= now.getTime()) {
      await this.revokeFamily(token.familyId, token.userId, 'SESSION_MAX_AGE', now, {
        maxDays: limits.maxDays,
      });
      throw sessionExpired();
    }

    // Deterministic successor (ADR-019): a replay while it is unused returns this same
    // token, so concurrent requests all set one identical cookie.
    const next = this.tokens.successorOf(raw);
    const expiresAt = this.refreshExpiry(limits, now, token.sessionStartedAt);
    try {
      await this.db.client.$transaction(async (tx) => {
        const nextId = uuidv7();
        // Conditional update = optimistic lock: of two requests presenting the same token only
        // one can rotate it; the loser sees count 0 and is handled as a replay below.
        const { count } = await tx.refreshToken.updateMany({
          where: { id: token.id, revokedAt: null },
          data: { revokedAt: now, replacedById: nextId },
        });
        if (count !== 1) throw new RotationConflict();
        await tx.refreshToken.create({
          data: {
            id: nextId,
            tenantId: user.tenantId,
            userId: user.id,
            tokenHash: next.hash,
            familyId: token.familyId,
            sessionStartedAt: token.sessionStartedAt,
            expiresAt,
            ...clientFacts(),
          },
        });
        // Not audited (ADR-017): rotation is session bookkeeping every 15 minutes per open tab.
        // Login, logout, reuse and revocation are the audited session events.
      });
    } catch (err) {
      if (!(err instanceof RotationConflict)) throw err;
      // A concurrent request (another tab) rotated the same token first, or a logout revoked
      // it meanwhile. Re-read its committed state and apply the replay rules to it.
      const current = await this.db.client.refreshToken.findFirst({ where: { id: token.id } });
      if (!current?.revokedAt || !current.replacedById) throw sessionExpired();
      return this.replayRotated(raw, current, now);
    }
    this.setUserActor(user);
    return this.issue(user, token.familyId, next.raw, expiresAt);
  }

  /**
   * A token that was already rotated is presented again. While its successor is unrevoked
   * (= nobody has refreshed with it yet) and unexpired, the successor is handed out again: no
   * database write, so nothing to audit. Anything else is reuse.
   *
   * No time limit (ADR-058, replacing ADR-019's 30 s): on mobile data a rotation's response is
   * often lost (the phone changes network, Android freezes the app mid-request). The phone keeps
   * the old cookie and presents it at its next refresh, minutes or hours later. An unused
   * successor proves nobody else continued the session, so this is not theft. A thief holding the
   * old token is still caught: as soon as either side refreshes with the successor, the other
   * side's next refresh presents a used token, and the family is revoked.
   */
  private async replayRotated(
    raw: string,
    token: {
      familyId: string;
      userId: string;
      revokedAt: Date | null;
      replacedById: string | null;
    },
    now: Date,
  ): Promise<IssuedSession> {
    if (token.replacedById) {
      const successor = this.tokens.successorOf(raw);
      const next = await this.db.client.refreshToken.findFirst({
        where: { id: token.replacedById, tokenHash: successor.hash, revokedAt: null },
        select: { expiresAt: true },
      });
      if (next && next.expiresAt.getTime() > now.getTime()) {
        const user = await this.users.findActiveWithAccess(token.userId);
        if (user) {
          this.setUserActor(user);
          return this.issue(user, token.familyId, successor.raw, next.expiresAt);
        }
      }
    }
    await this.revokeForReuse(token.familyId, token.userId, now);
    throw sessionExpired();
  }

  /**
   * `POST /auth/logout`: revokes the session (token family) of the cookie, if any.
   * Idempotent: an unknown or already revoked token is not an error.
   *
   * @param raw - Raw token from the `eg_refresh` cookie.
   * @sideeffect Revokes the family and records `AUTH.LOGGED_OUT` when something was revoked.
   */
  async logout(raw: string | undefined): Promise<void> {
    if (!raw) return;
    // Cross-tenant by design, as in refresh().
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hash(raw) },
      select: { familyId: true, userId: true, tenantId: true },
    });
    if (!token) return;
    RequestContext.setTenant(token.tenantId);
    const user = await this.db.client.user.findFirst({
      where: { id: token.userId },
      select: { id: true, name: true, employeeCode: true, role: { select: { code: true } } },
    });
    if (user) {
      RequestContext.setActor({
        type: ActorType.USER,
        userId: user.id,
        name: user.name,
        roleCode: user.role.code,
      });
    }
    const now = new Date();
    await this.db.client.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { familyId: token.familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      // Nothing changed (already logged out): nothing to audit.
      if (count === 0) return;
      await this.audit.record(tx, {
        action: 'AUTH.LOGGED_OUT',
        entity: 'User',
        entityId: token.userId,
        entityLabel: user ? userAuditLabel(user) : null,
        meta: { sessionId: token.familyId },
      });
    });
  }

  // ─── Login internals ─────────────────────────────────────────────────────────────────────

  /**
   * Checks the secret of one identified account and starts a session or records the failure.
   *
   * Growing delay under concurrency (A6, ADR-047; counting first as in ADR-030): the attempt is
   * counted BEFORE the secret is verified ({@link reserveAttempt}), atomically, and from the
   * delay threshold on the same statement sets the wait for the next try. So of a parallel burst
   * only the free attempts plus one per wait are ever verified; the others are refused with
   * 429 LOGIN_DELAYED. The argon2 verification always runs, so timing doesn't depend on the path.
   */
  private async authenticate(
    user: LoginCandidate,
    secret: string,
    client: LoginClient,
  ): Promise<IssuedSession> {
    const method: LoginMethod = 'PASSWORD';
    const now = new Date();
    const policy = await this.lockoutPolicy(user.tenantId);
    const slot = await this.reserveAttempt(user, now, policy, client.clean);
    const valid = await this.hasher.verify(user.passwordHash, secret);

    if (slot.delayedUntil) {
      await this.recordDelayedAttempt(user, method, now);
      throw loginDelayed(slot.delayedUntil, now);
    }
    if (!valid) {
      await this.registerFailure(user, method, slot.attempt, now, policy);
      // From the threshold on, say how long to wait instead of a bare 401.
      if (slot.nextTryAt && isLocked(slot.nextTryAt, now)) throw loginDelayed(slot.nextTryAt, now);
      throw invalidCredentials();
    }
    LOGIN_FAILURES.clear(client.key);
    return this.startSession(user, method, now);
  }

  /**
   * Counts a login attempt before its secret is checked, in one atomic statement:
   * `UPDATE … SET failed_login_count = failed_login_count + 1, locked_until = <wait> … WHERE
   * <no wait running, or the client is clean> RETURNING`. Row-level locking gives concurrent
   * attempts distinct numbers 1, 2, 3 … From attempt number `maxAttempts` on, the same statement
   * sets `locked_until` to now + 2^(n − maxAttempts) s, capped at `maxDelayMinutes` (the SQL
   * mirrors {@link backoffSeconds}; never shortening a longer wait already set). A success resets
   * both afterwards (startSession); a failure keeps them.
   *
   * @param clean - The client has not tried this sign-in without success: it may try (once)
   *                while the wait runs, so nobody can keep the real user out (A6).
   * @returns The attempt's number and the wait now in force, or the end of the running wait
   *          when the attempt was refused (nothing was counted then).
   */
  private async reserveAttempt(
    user: LoginCandidate,
    now: Date,
    policy: LockoutPolicy,
    clean: boolean,
  ): Promise<AttemptSlot> {
    const capSeconds = policy.maxDelayMinutes * 60;
    // Two tries: if the wait expires between the refused UPDATE and the SELECT, the second
    // UPDATE succeeds. A third outcome is only possible for a deleted row.
    for (let i = 0; i < 2; i++) {
      // Base client with an explicit tenant_id: the request is not authenticated yet.
      const [row] = await this.prisma.$queryRaw<
        Array<{ failed_login_count: number; locked_until: Date | null }>
      >(Prisma.sql`
        UPDATE users
           SET failed_login_count = failed_login_count + 1,
               locked_until = CASE
                 WHEN failed_login_count + 1 >= ${policy.maxAttempts}::int THEN GREATEST(
                   COALESCE(locked_until, ${now}::timestamptz),
                   ${now}::timestamptz + make_interval(secs => LEAST(
                     power(2, LEAST(failed_login_count + 1 - ${policy.maxAttempts}::int, 30)),
                     ${capSeconds}::int)))
                 ELSE locked_until
               END
         WHERE id = ${user.id}::uuid AND tenant_id = ${user.tenantId}::uuid
           AND (locked_until IS NULL OR locked_until <= ${now}::timestamptz OR ${clean}::boolean)
        RETURNING failed_login_count, locked_until`);
      if (row) {
        return { attempt: row.failed_login_count, nextTryAt: row.locked_until, delayedUntil: null };
      }
      const current = await this.prisma.user.findFirst({
        where: { id: user.id, tenantId: user.tenantId },
        select: { lockedUntil: true },
      });
      if (current?.lockedUntil && isLocked(current.lockedUntil, now)) {
        return { attempt: 0, nextTryAt: null, delayedUntil: current.lockedUntil };
      }
      if (!current) break;
    }
    // The account vanished mid-request: an ordinary failure, nothing to count.
    throw invalidCredentials();
  }

  /**
   * Audits an attempt refused because the wait runs (whatever the secret was), at most once per
   * account per {@link DELAYED_AUDIT_DEDUPE_MS}: these attempts are not verified, so a flood of
   * them must not flood the trail. No personal data: the account id and the reason only.
   */
  private async recordDelayedAttempt(
    user: LoginCandidate,
    method: LoginMethod,
    now: Date,
  ): Promise<void> {
    if (!this.delayedDedupe.shouldRecord(user.id, DELAYED_AUDIT_DEDUPE_MS, now.getTime())) return;
    await this.audit.recordOutcome({
      tenantId: user.tenantId,
      action: 'AUTH.LOGIN_FAILED',
      outcome: Outcome.DENIED,
      entity: 'User',
      entityId: user.id,
      entityLabel: userAuditLabel(user),
      meta: { method, reason: 'LOGIN_DELAYED' },
    });
  }

  /**
   * Records a verified wrong password (already counted by {@link reserveAttempt}) as
   * `AUTH.LOGIN_FAILED`, with the wait it set; the attempt that starts the growing delay also
   * records `AUTH.LOGIN_DELAYED`, once per episode (the counter only resets on a success or an
   * admin unlock). One transaction, base client with an explicit tenantId: the request is not
   * authenticated, and the ambiguous-email case touches several tenants in one request.
   *
   * @param attempt - The attempt number reserved for this request.
   */
  private async registerFailure(
    user: LoginCandidate,
    method: LoginMethod,
    attempt: number,
    now: Date,
    policy: LockoutPolicy,
  ): Promise<void> {
    const delaySeconds = backoffSeconds(attempt, policy);
    await this.prisma.$transaction(async (tx) => {
      const target = { entity: 'User', entityId: user.id, entityLabel: userAuditLabel(user) };
      await this.audit.record(tx, {
        tenantId: user.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.FAILED,
        ...target,
        meta: {
          method,
          reason: 'INVALID_CREDENTIALS',
          failedAttempts: attempt,
          ...(delaySeconds > 0 ? { delaySeconds } : {}),
        },
      });
      if (attempt === policy.maxAttempts) {
        await this.audit.record(tx, {
          tenantId: user.tenantId,
          action: 'AUTH.LOGIN_DELAYED',
          outcome: Outcome.DENIED,
          ...target,
          meta: {
            method,
            failedAttempts: attempt,
            delaySeconds,
            maxDelayMinutes: policy.maxDelayMinutes,
            at: now.toISOString(),
          },
        });
      }
    });
  }

  /**
   * The same email or mobile exists in several tenants (ADR-015, ADR-041). If the password matches none of them
   * this is an ordinary failure (counted for each account). If it matches, we know the caller
   * owns at least one account but not which one is meant: refuse with 409 so the client asks
   * for the organisation code. Never logs in on a guess.
   *
   * An account whose wait runs (and this client is not clean for it) never counts as a match
   * (review finding #1): otherwise a correct password would still answer 409 while wrong ones
   * answer 401, and the delay would never stop the guessing. Every candidate is still verified,
   * so timing doesn't depend on which accounts are held back.
   *
   * Every attempt is counted on every candidate it may try before verification, as in
   * {@link authenticate} (review #2). Candidates the password does not match get an ordinary
   * failure (also when another candidate matches, so guessing across tenants is bounded too).
   * A matched candidate's attempt stays counted: a 409 is not a session, and the next login
   * with the organisation code resets the counter. Timing still grows with the number of
   * candidates (at most MAX_EMAIL_CANDIDATES); ADR-030 records why that is accepted (n1).
   */
  private async ambiguousLogin(
    candidates: LoginCandidate[],
    password: string,
    client: LoginClient,
  ): Promise<IssuedSession> {
    const now = new Date();
    const open: Array<{
      candidate: LoginCandidate;
      attempt: number;
      nextTryAt: Date | null;
      valid: boolean;
      policy: LockoutPolicy;
    }> = [];
    const delayed: Array<{ candidate: LoginCandidate; delayedUntil: Date }> = [];
    for (const candidate of candidates) {
      // Each candidate is in its own tenant, with its own policy.
      const policy = await this.lockoutPolicy(candidate.tenantId);
      const slot = await this.reserveAttempt(candidate, now, policy, client.clean);
      const valid = await this.hasher.verify(candidate.passwordHash, password);
      if (slot.delayedUntil) delayed.push({ candidate, delayedUntil: slot.delayedUntil });
      else
        open.push({ candidate, attempt: slot.attempt, nextTryAt: slot.nextTryAt, valid, policy });
    }
    // Attempts refused by a running wait are audited (deduplicated) whatever the password was.
    for (const { candidate } of delayed)
      await this.recordDelayedAttempt(candidate, 'PASSWORD', now);
    const waits = delayed.map((d) => d.delayedUntil);
    const matches = open.filter((o) => o.valid).map((o) => o.candidate);
    for (const o of open.filter((x) => !x.valid)) {
      await this.registerFailure(o.candidate, 'PASSWORD', o.attempt, now, o.policy);
      if (o.nextTryAt && isLocked(o.nextTryAt, now)) waits.push(o.nextTryAt);
    }
    if (matches.length === 0) {
      // Every account is held back now: the same 429 as a single account, with the earliest
      // time one of them can be tried again.
      if (waits.length === candidates.length) throw loginDelayed(earliest(waits), now);
      throw invalidCredentials();
    }
    for (const match of matches) {
      await this.audit.recordOutcome({
        tenantId: match.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: match.id,
        entityLabel: userAuditLabel(match),
        meta: { method: 'PASSWORD', reason: 'TENANT_REQUIRED' },
      });
    }
    // No details: the organisations are never listed to an unauthenticated caller.
    throw new AppException(
      HttpStatus.CONFLICT,
      ErrorCode.TENANT_REQUIRED,
      'This sign-in is used in more than one organisation. Enter your organisation code and try again.',
    );
  }

  /**
   * Successful credentials: reset the attempt counter and the wait, open a token family (its
   * `session_started_at` = now, A13) and record `AUTH.LOGGED_IN`, all in one tenant-scoped
   * transaction. The attempt was admitted by {@link reserveAttempt}, so the reset is
   * unconditional (a wait set by this same attempt, or by a parallel wrong one, ends here).
   */
  private async startSession(
    candidate: LoginCandidate,
    method: LoginMethod,
    now: Date,
  ): Promise<IssuedSession> {
    RequestContext.setTenant(candidate.tenantId);
    const user = await this.users.findActiveWithAccess(candidate.id);
    if (!user) throw invalidCredentials(); // deactivated a moment ago
    this.setUserActor(user);

    const token = this.tokens.generate();
    const familyId = uuidv7();
    const limits = await this.sessionLimits(candidate.tenantId, user.role.code);
    const expiresAt = this.refreshExpiry(limits, now, now);
    await this.db.client.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
      });
      await tx.refreshToken.create({
        data: {
          id: uuidv7(),
          tenantId: user.tenantId,
          userId: user.id,
          tokenHash: token.hash,
          familyId,
          sessionStartedAt: now,
          expiresAt,
          ...clientFacts(),
        },
      });
      await this.audit.record(tx, {
        action: 'AUTH.LOGGED_IN',
        entity: 'User',
        entityId: user.id,
        entityLabel: userAuditLabel(user),
        meta: { method, sessionId: familyId },
      });
    });
    return this.issue(user, familyId, token.raw, expiresAt);
  }

  // ─── Session internals ───────────────────────────────────────────────────────────────────

  /** Signs the access token and builds the response. */
  private async issue(
    user: UserWithAccess,
    familyId: string,
    refreshToken: string,
    refreshExpiresAt: Date,
  ): Promise<IssuedSession> {
    const claims: AccessTokenClaims = {
      sub: user.id,
      tid: user.tenantId,
      rol: user.role.code,
      sid: familyId,
    };
    const accessToken = await this.jwt.signAsync(claims);
    return {
      response: {
        accessToken,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: await this.users.toAuthUser(user),
      },
      refreshToken,
      refreshExpiresAt,
    };
  }

  /**
   * Reuse of a rotated token: revoke the family and record a SECURITY event.
   *
   * Only when something was revoked (review n2): replaying a token of a family that is already
   * dead (an earlier reuse, logout, admin revocation) changes nothing and can't be used for
   * anything, and recording every replay would let a script holding an old cookie flood the
   * trail. The first reuse, the one that kills the session, is always recorded.
   */
  private async revokeForReuse(familyId: string, userId: string, now: Date): Promise<void> {
    const revoked = await this.db.client.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      if (count === 0) return 0;
      await this.audit.record(tx, {
        action: 'SECURITY.REFRESH_TOKEN_REUSED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: userId,
        meta: { sessionId: familyId, revokedTokens: count },
      });
      return count;
    });
    if (revoked > 0) {
      this.logger.warn(`Refresh token reuse detected; session ${familyId} revoked`);
    } else {
      this.logger.debug(`Replay of a token of the already revoked session ${familyId}`);
    }
  }

  /**
   * Revokes every open session (all token families) of a user, inside the caller's transaction,
   * and records `AUTH.SESSION_REVOKED` there when something was revoked. Used by people
   * administration (ADR-041) when a password is reset or a user is deactivated. Access
   * tokens die with their session: the JWT guard requires an unrevoked token of the family.
   *
   * @param tx      - The caller's tenant-scoped transaction (the admin change and the
   *                  revocation commit or roll back together).
   * @param userId  - The user whose sessions end.
   * @param reason  - Why, for `meta.reason` (e.g. `PASSWORD_RESET`, `USER_DEACTIVATED`).
   * @param options.keepSessionId - A session to keep: an admin resetting their own password
   *                  stays signed in on the device they did it from.
   * @returns The number of refresh tokens revoked.
   * @sideeffect Audit `AUTH.SESSION_REVOKED` (no record when there was nothing to revoke).
   */
  async revokeUserSessions(
    tx: TenantTx,
    userId: string,
    reason: string,
    options: { keepSessionId?: string } = {},
  ): Promise<number> {
    const { count } = await tx.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(options.keepSessionId ? { familyId: { not: options.keepSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    if (count > 0) {
      await this.audit.record(tx, {
        action: 'AUTH.SESSION_REVOKED',
        entity: 'User',
        entityId: userId,
        meta: { reason, revokedTokens: count },
      });
    }
    return count;
  }

  /**
   * Revokes a family for a non-theft reason (the user was deactivated, the session reached its
   * absolute lifetime) and records `AUTH.SESSION_REVOKED` when something was revoked.
   *
   * @param extra - Additional non-personal meta (e.g. `maxDays`).
   */
  private async revokeFamily(
    familyId: string,
    userId: string,
    reason: string,
    now: Date,
    extra: Record<string, number | string> = {},
  ): Promise<void> {
    await this.db.client.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        action: 'AUTH.SESSION_REVOKED',
        entity: 'User',
        entityId: userId,
        meta: { sessionId: familyId, reason, ...extra },
      });
    });
  }

  private setUserActor(user: UserWithAccess): void {
    RequestContext.setActor({
      type: ActorType.USER,
      userId: user.id,
      name: user.name,
      roleCode: user.role.code,
    });
  }
}

/** IP, user agent and device of the current request, stored with a refresh token. */
function clientFacts(): {
  createdIp: string | null;
  userAgent: string | null;
  deviceId: string | null;
} {
  const ctx = RequestContext.get();
  return { createdIp: ctx.ip, userAgent: ctx.userAgent, deviceId: ctx.deviceId };
}

function invalidCredentials(): AppException {
  return new AppException(
    HttpStatus.UNAUTHORIZED,
    ErrorCode.INVALID_CREDENTIALS,
    'Email, mobile number or password is incorrect.',
  );
}

/**
 * 429 LOGIN_DELAYED (A6): too many wrong passwords in a row; the next try is allowed after
 * `details.retryAfterSeconds` (the controller also sets the Retry-After header).
 */
function loginDelayed(until: Date, now: Date): AppException {
  const retryAfterSeconds = delayRemainingSeconds(until, now);
  return new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    ErrorCode.LOGIN_DELAYED,
    `Too many wrong passwords. Try again in ${retryAfterSeconds} second(s).`,
    { retryAfterSeconds },
  );
}

/** The earliest of several dates (the list is never empty where it is called). */
function earliest(dates: Date[]): Date {
  return new Date(Math.min(...dates.map((d) => d.getTime())));
}

function sessionExpired(): AppException {
  return new AppException(
    HttpStatus.UNAUTHORIZED,
    ErrorCode.UNAUTHENTICATED,
    'Please sign in again.',
  );
}
