-- Security hardening batch 2 (docs/SECURITY_PLAN.md, ADR-047).
--
-- 1. A13 absolute session lifetime: every refresh token carries the time its session (token
--    family) began, copied on each rotation, so refresh can be refused once
--    `auth.sessionMaxDays` have passed since the password was entered. Existing tokens get the
--    creation time of the oldest token of their family (= the login), then the column is made
--    NOT NULL.
-- 2. A6 config key rename: `auth.lockout.minutes` (lock duration) became
--    `auth.lockout.maxDelayMinutes` (longest wait of the growing delay, 1-60). A tenant's saved
--    value is carried over, clamped to the new range. config_history keeps the old rows as they
--    were (append-only); the API ignores rows of keys no longer in the registry anyway.
-- 3. A13 guard default: guards' shared gate devices keep a sign-in for 90 days instead of the
--    30-day default, as a ROLE override of `auth.sessionMaxDays` for every tenant's GUARD role
--    (admins can change or reset it in Config Studio; the seed creates it for the demo tenant).
-- Config changes (2, 3) bump the tenant's config_version so running APIs reload their cache.
-- Data changes made by a migration are not in the audit trail (it is written by the API); this
-- file and ADR-047 are their record.

-- 1. Session start of every refresh token.
ALTER TABLE "refresh_tokens" ADD COLUMN "session_started_at" TIMESTAMPTZ(3);

UPDATE "refresh_tokens" AS t
   SET "session_started_at" = f.started
  FROM (SELECT "family_id", min("created_at") AS started
          FROM "refresh_tokens"
         GROUP BY "family_id") AS f
 WHERE t."family_id" = f."family_id";

ALTER TABLE "refresh_tokens" ALTER COLUMN "session_started_at" SET NOT NULL;

-- 2. auth.lockout.minutes -> auth.lockout.maxDelayMinutes (plain values only; the key is not
--    sensitive, so is_encrypted is always false for it).
WITH renamed AS (
  UPDATE "config_entries"
     SET "key" = 'auth.lockout.maxDelayMinutes',
         "value" = to_jsonb(LEAST(GREATEST(round(("value" #>> '{}')::numeric)::int, 1), 60)),
         "version" = "version" + 1,
         "updated_at" = now()
   WHERE "key" = 'auth.lockout.minutes'
     AND NOT "is_encrypted"
     AND jsonb_typeof("value") = 'number'
  RETURNING "tenant_id"
)
UPDATE "tenants" SET "config_version" = "config_version" + 1
 WHERE "id" IN (SELECT "tenant_id" FROM renamed);

-- 3. auth.sessionMaxDays = 90 for every GUARD role that has no value of its own yet.
WITH added AS (
  INSERT INTO "config_entries"
         ("id", "tenant_id", "key", "scope_type", "scope_id", "value", "is_encrypted", "version",
          "created_at", "updated_at")
  SELECT gen_random_uuid(), r."tenant_id", 'auth.sessionMaxDays', 'ROLE', r."id", '90'::jsonb,
         false, 1, now(), now()
    FROM "roles" AS r
   WHERE r."code" = 'GUARD'
     AND NOT EXISTS (SELECT 1 FROM "config_entries" AS c
                      WHERE c."tenant_id" = r."tenant_id" AND c."key" = 'auth.sessionMaxDays'
                        AND c."scope_type" = 'ROLE' AND c."scope_id" = r."id")
  RETURNING "tenant_id"
)
UPDATE "tenants" SET "config_version" = "config_version" + 1
 WHERE "id" IN (SELECT DISTINCT "tenant_id" FROM added);
