/**
 * @file env.ts
 * @module common/config
 *
 * Loads and validates the process environment once, at startup (fail fast). Every other part of
 * the API reads settings from the typed `AppEnv` (injected as `APP_ENV`), never from
 * `process.env` directly, so a missing or malformed variable stops the server with a clear
 * message instead of failing later at the first request that needs it.
 *
 * Only infrastructure settings and secrets live here (docs/SETUP.md §2). Business behaviour is
 * configured per tenant/site through ConfigService (SYSTEM_DESIGN §5), not through env vars.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** A 256-bit key written as 64 hex characters (generated with `crypto.randomBytes(32)`). */
const hexKey = z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters (32 random bytes)');

const postgresUrl = z
  .url()
  .refine((v) => /^postgres(ql)?:\/\//.test(v), 'must be a postgresql:// URL');

/** Zod schema of the environment variables the API uses. */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
    /**
     * Interface the API listens on (review n7, ADR-030). Loopback by default: in production nginx
     * on the same host is the only client, and in development the Vite proxy is. Set `0.0.0.0`
     * (or `::`) only to reach the API directly from another machine.
     */
    API_HOST: z
      .string()
      .trim()
      .min(1)
      .regex(/^[0-9A-Za-z.:-]+$/, 'must be an IP address or host name')
      .default('127.0.0.1'),
    /** The only browser origin allowed by CORS (credentials are sent, so no wildcard). */
    WEB_ORIGIN: z.url(),
    /** Base URL used in links inside notifications. */
    PUBLIC_WEB_URL: z.url(),
    /** Runtime connection as the least-privilege `entrygate_app` role (ADR-009). */
    DATABASE_URL: postgresUrl,
    /**
     * Max pooled DB connections. Kept small: the production server has 2 GB RAM shared with
     * other apps, and Postgres spends ~10 MB per connection (SYSTEM_DESIGN §12).
     */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    JWT_ACCESS_SECRET: hexKey,
    JWT_REFRESH_SECRET: hexKey,
    /** HMAC key for ID numbers. Never change after go-live: existing hashes would stop matching. */
    ID_HASH_KEY: hexKey,
    /** AES-256-GCM key for channel secrets stored in the DB. */
    CONFIG_ENCRYPTION_KEY: hexKey,
    UPLOAD_DIR: z.string().min(1).default('./var/uploads'),
    /**
     * Web Push (VAPID, ADR-034). Generate with `npx web-push generate-vapid-keys`. All three empty
     * = push is switched off: PUSH notifications are recorded as SKIPPED (PUSH_NOT_CONFIGURED) and
     * the in-app channels still work.
     */
    VAPID_PUBLIC_KEY: z.string().trim().optional().default(''),
    VAPID_PRIVATE_KEY: z.string().trim().optional().default(''),
    /** `mailto:` or `https:` contact the push services can reach (required by VAPID). */
    VAPID_SUBJECT: z.string().trim().optional().default(''),
    /**
     * The in-process job poller (scheduled_tasks, ADR-034). `false` on extra API instances so only
     * one process runs jobs (claims are SKIP LOCKED, so two pollers are safe, just wasteful).
     * Integration tests never start it (main.ts starts it, tests build the app themselves).
     */
    SCHEDULER_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Seconds between poller ticks (due approval timeouts fire at most this late). */
    SCHEDULER_POLL_SECONDS: z.coerce.number().int().min(2).max(300).default(15),
    /**
     * General API rate limit per client IP, requests per minute over all routes (SECURITY_PLAN A1,
     * ADR-045). Generous on purpose: every guard tablet and host phone of an office can share one
     * NAT address. An infrastructure value (it protects this server), not a tenant setting.
     */
    RATE_LIMIT_IP_PER_MIN: z.coerce.number().int().min(10).max(1_000_000).default(1200),
    /**
     * General API rate limit per signed-in user, requests per minute (A1). The "Inside now" screen
     * loads one photo thumbnail per visitor, so this must stay well above a busy screen's burst.
     */
    RATE_LIMIT_USER_PER_MIN: z.coerce.number().int().min(10).max(1_000_000).default(600),
    /** Where audit archive files are written (§11.4); relative to the API's working directory. */
    AUDIT_ARCHIVE_DIR: z.string().min(1).default('./var/audit-archive'),
    /**
     * HMAC key (64 hex) that signs audit archive manifests. Optional: when empty a key is derived
     * from CONFIG_ENCRYPTION_KEY (HKDF, label "audit-archive"), so archives are still signed.
     */
    AUDIT_ARCHIVE_KEY: z
      .string()
      .trim()
      .regex(/^([0-9a-fA-F]{64})?$/, 'must be 64 hex characters or empty')
      .optional()
      .default(''),
    /**
     * Production only: set `true` to allow a non-loopback API_HOST (the API would then be
     * reachable without nginx and its rate limits). Off by default (SECURITY_PLAN A9).
     */
    API_HOST_PUBLIC_OK: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // SECURITY_PLAN A9: weak production settings that still pass the per-variable rules.
    const secrets: Array<[string, string]> = [
      ['JWT_ACCESS_SECRET', env.JWT_ACCESS_SECRET],
      ['JWT_REFRESH_SECRET', env.JWT_REFRESH_SECRET],
      ['ID_HASH_KEY', env.ID_HASH_KEY],
      ['CONFIG_ENCRYPTION_KEY', env.CONFIG_ENCRYPTION_KEY],
      ['AUDIT_ARCHIVE_KEY', env.AUDIT_ARCHIVE_KEY],
    ];
    const seen = new Map<string, string>();
    for (const [name, value] of secrets) {
      if (!value) continue;
      const first = seen.get(value.toLowerCase());
      if (first) {
        // Names only, never the value (the message reaches the logs).
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: `must differ from ${first} in production (one leaked key must not unlock the others)`,
        });
      } else {
        seen.set(value.toLowerCase(), name);
      }
    }
    for (const name of ['WEB_ORIGIN', 'PUBLIC_WEB_URL'] as const) {
      if (!env[name].startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message:
            'must be an https:// URL in production (refresh cookie, camera and push need it)',
        });
      }
    }
    const loopback = ['127.0.0.1', '::1', 'localhost'].includes(env.API_HOST.toLowerCase());
    if (!loopback && !env.API_HOST_PUBLIC_OK) {
      ctx.addIssue({
        code: 'custom',
        path: ['API_HOST'],
        message:
          'must be a loopback address in production (only nginx should reach the API); set API_HOST_PUBLIC_OK=true to override',
      });
    }
  });

/** The validated, typed environment. */
export type AppEnv = z.infer<typeof EnvSchema>;

/** Nest injection token for {@link AppEnv}. */
export const APP_ENV = Symbol('APP_ENV');

/**
 * Thrown when the environment is invalid. The message names the offending variables and the
 * rule they broke, but never their values: secrets must not end up in logs.
 */
export class EnvValidationError extends Error {
  /**
   * @param problems - One line per invalid variable, e.g. `JWT_ACCESS_SECRET: must be 64 hex…`.
   */
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n  ${problems.join('\n  ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Validates a set of environment variables.
 *
 * @param source - Usually `process.env`; tests pass a plain object.
 * @returns The typed environment with defaults applied.
 * @throws EnvValidationError if any variable is missing or malformed.
 */
export function parseEnv(source: Record<string, string | undefined>): AppEnv {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  return result.data;
}

/**
 * Finds the repo-root `.env`. Both `apps/api/src/common/config` (tests, tsx) and
 * `apps/api/dist/common/config` (compiled) are five directories below the repo root.
 */
function rootEnvFile(): string {
  return path.resolve(import.meta.dirname, '../../../../../.env');
}

let cached: AppEnv | undefined;

/**
 * Loads the repo-root `.env` (if present) into `process.env`, validates it and caches the
 * result. Variables already set in the real environment win, because `process.loadEnvFile`
 * does not overwrite them; production sets them through PM2 instead of a file.
 *
 * @returns The validated environment (same object on every call).
 * @throws EnvValidationError on invalid configuration.
 */
export function loadEnv(): AppEnv {
  if (cached) return cached;
  const file = rootEnvFile();
  if (existsSync(file)) process.loadEnvFile(file);
  cached = parseEnv(process.env);
  return cached;
}
