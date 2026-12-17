/**
 * @file auth.service.ts
 * @module auth
 *
 * Sessions (ROADMAP §3.1, SYSTEM_DESIGN §10): password login, PIN login, refresh-token rotation
 * with reuse detection, logout. Every outcome is audited (§11.1 `AUTH` / `SECURITY`).
 *
 * Tenancy before login: `POST /auth/login` carries no tenant, so the account is first looked up
 * across tenants by email (ADR-015); PIN login and refresh identify the tenant by slug / token
 * hash. Those pre-authentication lookups use the base PrismaService with an explicit
 * `tenantId` in every write. Once the user is identified, the tenant and actor go into the
 * RequestContext and the session is created through the tenant-scoped client.
 *
 * Error responses never say which part of the credentials was wrong (401 INVALID_CREDENTIALS).
 */
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ActorType,
  type AuthTokenResponse,
  ErrorCode,
  type LoginRequest,
  Outcome,
  type PinLoginRequest,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { type UserWithAccess, UsersService, userAuditLabel } from '../users/users.service.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  LOCKOUT_POLICY,
  type LoginMethod,
  REFRESH_REUSE_GRACE_SECONDS,
  REFRESH_TOKEN_TTL_DAYS,
} from './auth.constants.js';
import { PasswordHasher, RefreshTokenCrypto } from './credentials.js';
import { evaluateFailedAttempt, isLocked, lockRemainingSeconds } from './lockout.js';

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
  pinHash: string | null;
  lockedUntil: Date | null;
  employeeCode: string | null;
  role: { code: string };
}

const CANDIDATE_SELECT = {
  id: true,
  tenantId: true,
  passwordHash: true,
  pinHash: true,
  lockedUntil: true,
  employeeCode: true,
  role: { select: { code: true } },
} as const;

/**
 * Most accounts one email can match across tenants before we stop looking. Each candidate costs
 * an argon2 verification in the ambiguous case, so this bounds the work an attacker can cause.
 */
const MAX_EMAIL_CANDIDATES = 5;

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
  ) {}

  /**
   * `POST /auth/login`: email + password.
   *
   * @param dto - Validated body (email lower-cased; optional tenantSlug).
   * @returns The new session.
   * @throws 401 INVALID_CREDENTIALS, 409 ACCOUNT_AMBIGUOUS, 423 ACCOUNT_LOCKED.
   */
  async passwordLogin(dto: LoginRequest): Promise<IssuedSession> {
    // Cross-tenant by design (ADR-015): the email is unique per tenant only and the request has
    // no tenant. Only active users of active tenants are candidates.
    const candidates: LoginCandidate[] = await this.prisma.user.findMany({
      where: {
        email: dto.email,
        isActive: true,
        tenant: { status: 'ACTIVE', ...(dto.tenantSlug ? { slug: dto.tenantSlug } : {}) },
      },
      select: CANDIDATE_SELECT,
      orderBy: { id: 'asc' },
      take: MAX_EMAIL_CANDIDATES,
    });

    const [only] = candidates;
    if (candidates.length === 0 || !only) {
      await this.hasher.verify(null, dto.password);
      // No tenant, so no audit chain to write to (ADR-016); the log line has no email.
      this.logger.warn('Password login failed: no active account for the email');
      throw invalidCredentials('PASSWORD');
    }
    if (candidates.length === 1) return this.authenticate(only, dto.password, 'PASSWORD');
    return this.ambiguousLogin(candidates, dto.password);
  }

  /**
   * `POST /auth/pin-login`: tenant slug + employee code + PIN.
   *
   * @param dto - Validated body.
   * @returns The new session.
   * @throws 401 INVALID_CREDENTIALS, 423 ACCOUNT_LOCKED.
   */
  async pinLogin(dto: PinLoginRequest): Promise<IssuedSession> {
    // Cross-tenant lookup of the tenant itself (by its public slug), before any tenant is known.
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug },
      select: { id: true, status: true },
    });
    if (!tenant || tenant.status !== 'ACTIVE') {
      await this.hasher.verify(null, dto.pin);
      this.logger.warn('PIN login failed: unknown or inactive organisation');
      throw invalidCredentials('PIN');
    }
    const user: LoginCandidate | null = await this.prisma.user.findFirst({
      where: { tenantId: tenant.id, employeeCode: dto.employeeCode, isActive: true },
      select: CANDIDATE_SELECT,
    });
    if (!user) {
      await this.hasher.verify(null, dto.pin);
      // The employee code is an org-assigned code, not a personal data value, and helps spot
      // code-guessing; the PIN is never recorded.
      await this.audit.recordOutcome({
        tenantId: tenant.id,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.FAILED,
        meta: { method: 'PIN', reason: 'UNKNOWN_ACCOUNT', employeeCode: dto.employeeCode },
      });
      throw invalidCredentials('PIN');
    }
    return this.authenticate(user, dto.pin, 'PIN');
  }

  /**
   * `POST /auth/refresh`: rotates the refresh token and issues a new access token.
   * Presenting a token that was already rotated is treated as theft (the whole family is
   * revoked and `SECURITY.REFRESH_TOKEN_REUSED` is recorded), except inside the short grace
   * window of ADR-019: a token rotated less than REFRESH_REUSE_GRACE_SECONDS ago whose
   * successor is still unused gets that same successor again, so a lost response or two tabs
   * refreshing at once don't log the user out.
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

    // Deterministic successor (ADR-019): a replay inside the grace window returns this same
    // token, so concurrent requests all set one identical cookie.
    const next = this.tokens.successorOf(raw);
    const expiresAt = refreshExpiry(now);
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
   * A token that was already rotated is presented again. Inside the grace window, and only
   * while its successor is unrevoked (= nobody has refreshed with it yet), the successor is
   * handed out again: no database write, so nothing to audit. Anything else is reuse.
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
    const rotatedAgoMs = token.revokedAt ? now.getTime() - token.revokedAt.getTime() : Infinity;
    // A concurrent loser's `now` can be a few ms before the winner's revokedAt: negative is fine.
    if (token.replacedById && rotatedAgoMs <= REFRESH_REUSE_GRACE_SECONDS * 1000) {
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
   * The argon2 verification always runs (also when locked), so timing doesn't reveal the lock.
   */
  private async authenticate(
    user: LoginCandidate,
    secret: string,
    method: LoginMethod,
  ): Promise<IssuedSession> {
    const now = new Date();
    const valid = await this.hasher.verify(
      method === 'PASSWORD' ? user.passwordHash : user.pinHash,
      secret,
    );

    if (user.lockedUntil && isLocked(user.lockedUntil, now)) {
      await this.audit.recordOutcome({
        tenantId: user.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: user.id,
        entityLabel: userAuditLabel(user),
        meta: { method, reason: 'ACCOUNT_LOCKED' },
      });
      throw accountLocked(user.lockedUntil, now);
    }
    if (!valid) {
      const decision = await this.registerFailure(user, method, now);
      if (decision.lockedUntil) throw accountLocked(decision.lockedUntil, now);
      throw invalidCredentials(method);
    }
    return this.startSession(user, method, now);
  }

  /**
   * Counts a failed attempt and, at the threshold, locks the account, in one transaction with
   * the `AUTH.LOGIN_FAILED` (and `AUTH.ACCOUNT_LOCKED`) audit rows. Uses the base client with
   * an explicit tenantId because the request is not authenticated (no context tenant), and the
   * ambiguous-email case touches several tenants in one request.
   */
  private async registerFailure(
    user: LoginCandidate,
    method: LoginMethod,
    now: Date,
  ): Promise<{ lockedUntil: Date | null }> {
    return this.prisma.$transaction(async (tx) => {
      // Atomic increment: concurrent failures can't overwrite each other's count.
      const { failedLoginCount } = await tx.user.update({
        where: { id: user.id, tenantId: user.tenantId },
        data: { failedLoginCount: { increment: 1 } },
        select: { failedLoginCount: true },
      });
      const decision = evaluateFailedAttempt(failedLoginCount, now, LOCKOUT_POLICY);
      const target = { entity: 'User', entityId: user.id, entityLabel: userAuditLabel(user) };
      await this.audit.record(tx, {
        tenantId: user.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.FAILED,
        ...target,
        meta: { method, reason: 'INVALID_CREDENTIALS', failedAttempts: failedLoginCount },
      });
      if (decision.lock) {
        await tx.user.update({
          where: { id: user.id, tenantId: user.tenantId },
          data: { lockedUntil: decision.lockedUntil, failedLoginCount: 0 },
        });
        await this.audit.record(tx, {
          tenantId: user.tenantId,
          action: 'AUTH.ACCOUNT_LOCKED',
          outcome: Outcome.DENIED,
          ...target,
          meta: {
            method,
            failedAttempts: failedLoginCount,
            lockMinutes: LOCKOUT_POLICY.lockMinutes,
            lockedUntil: decision.lockedUntil,
          },
        });
      }
      return { lockedUntil: decision.lockedUntil };
    });
  }

  /**
   * The same email exists in several tenants (ADR-015). If the password matches none of them
   * this is an ordinary failure (counted for each account). If it matches, we know the caller
   * owns at least one account but not which one is meant: refuse with 409 so the client asks
   * for the organisation code. Never logs in on a guess.
   *
   * Locked accounts never count as a match (review finding #1): otherwise a correct password
   * on a locked account would still answer 409 while wrong ones answer 401, and since failures
   * on locked accounts aren't counted, the lockout would never stop the guessing. Every
   * candidate is still verified, so timing doesn't depend on which accounts are locked.
   */
  private async ambiguousLogin(
    candidates: LoginCandidate[],
    password: string,
  ): Promise<IssuedSession> {
    const now = new Date();
    const open: Array<{ candidate: LoginCandidate; valid: boolean }> = [];
    const locked: LoginCandidate[] = [];
    for (const candidate of candidates) {
      const valid = await this.hasher.verify(candidate.passwordHash, password);
      if (isLocked(candidate.lockedUntil, now)) locked.push(candidate);
      else open.push({ candidate, valid });
    }
    // Attempts on a locked account are refused and audited whatever the password was.
    for (const candidate of locked) {
      await this.audit.recordOutcome({
        tenantId: candidate.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: candidate.id,
        entityLabel: userAuditLabel(candidate),
        meta: { method: 'PASSWORD', reason: 'ACCOUNT_LOCKED' },
      });
    }
    const lockEnds = locked.map((c) => c.lockedUntil).filter((d): d is Date => d !== null);
    const matches = open.filter((o) => o.valid).map((o) => o.candidate);
    if (matches.length === 0) {
      for (const { candidate } of open) {
        const decision = await this.registerFailure(candidate, 'PASSWORD', now);
        if (decision.lockedUntil) lockEnds.push(decision.lockedUntil);
      }
      // Every account is locked now: same 423 as a single locked account, with the earliest
      // time one of them becomes usable again.
      if (lockEnds.length === candidates.length) throw accountLocked(earliest(lockEnds), now);
      throw invalidCredentials('PASSWORD');
    }
    for (const match of matches) {
      await this.audit.recordOutcome({
        tenantId: match.tenantId,
        action: 'AUTH.LOGIN_FAILED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: match.id,
        entityLabel: userAuditLabel(match),
        meta: { method: 'PASSWORD', reason: 'ACCOUNT_AMBIGUOUS' },
      });
    }
    throw new AppException(
      HttpStatus.CONFLICT,
      ErrorCode.ACCOUNT_AMBIGUOUS,
      'This email is used in more than one organisation. Enter your organisation code and try again.',
    );
  }

  /**
   * Successful credentials: reset the lockout, open a token family and record
   * `AUTH.LOGGED_IN`, all in one tenant-scoped transaction.
   */
  private async startSession(
    candidate: LoginCandidate,
    method: LoginMethod,
    now: Date,
  ): Promise<IssuedSession> {
    RequestContext.setTenant(candidate.tenantId);
    const user = await this.users.findActiveWithAccess(candidate.id);
    if (!user) throw invalidCredentials(method); // deactivated a moment ago
    this.setUserActor(user);

    const token = this.tokens.generate();
    const familyId = uuidv7();
    const expiresAt = refreshExpiry(now);
    await this.db.client.$transaction(async (tx) => {
      // Conditional on "not locked": a parallel failing request may have locked the account
      // after we read it; the lock wins.
      const { count } = await tx.user.updateMany({
        where: { id: user.id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
        data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
      });
      if (count !== 1) throw accountLocked(new Date(now.getTime() + 60_000), now);
      await tx.refreshToken.create({
        data: {
          id: uuidv7(),
          tenantId: user.tenantId,
          userId: user.id,
          tokenHash: token.hash,
          familyId,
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

  /** Reuse of a rotated token: revoke the family and record a SECURITY event. */
  private async revokeForReuse(familyId: string, userId: string, now: Date): Promise<void> {
    await this.db.client.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: now },
      });
      await this.audit.record(tx, {
        action: 'SECURITY.REFRESH_TOKEN_REUSED',
        outcome: Outcome.DENIED,
        entity: 'User',
        entityId: userId,
        meta: { sessionId: familyId, revokedTokens: count },
      });
    });
    this.logger.warn(`Refresh token reuse detected; session ${familyId} revoked`);
  }

  /**
   * Revokes every open session (all token families) of a user, inside the caller's transaction,
   * and records `AUTH.SESSION_REVOKED` there when something was revoked. Used by people
   * administration (ADR-025) when a password or PIN is reset or a user is deactivated. Access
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

  /** Revokes a family for a non-security reason (e.g. the user was deactivated). */
  private async revokeFamily(
    familyId: string,
    userId: string,
    reason: string,
    now: Date,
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
        meta: { sessionId: familyId, reason },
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

function refreshExpiry(now: Date): Date {
  return new Date(now.getTime() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
}

function invalidCredentials(method: LoginMethod): AppException {
  return new AppException(
    HttpStatus.UNAUTHORIZED,
    ErrorCode.INVALID_CREDENTIALS,
    method === 'PIN' ? 'Employee code or PIN is incorrect.' : 'Email or password is incorrect.',
  );
}

function accountLocked(lockedUntil: Date, now: Date): AppException {
  const retryAfterSeconds = lockRemainingSeconds(lockedUntil, now);
  return new AppException(
    HttpStatus.LOCKED,
    ErrorCode.ACCOUNT_LOCKED,
    `Too many failed attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`,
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
