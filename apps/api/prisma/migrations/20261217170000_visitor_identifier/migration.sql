-- Migration visitor_identifier (demo track D2b, ADR-024).
--
-- Why: the tenant admin chooses what identifies a returning visitor: mobile number (default),
-- email, a government ID number or a custom code (employee code, student ID…). Until Config Core
-- exists (ROADMAP step 2) the choice lives in `tenants.settings.visitorIdentifier`.
--
-- visitors gets identifier_type / identifier_value / identifier_display, and uniqueness moves from
-- (tenant_id, mobile) to (tenant_id, identifier_type, identifier_value). Existing visitors were all
-- identified by mobile, so they are backfilled as MOBILE with value = display = mobile. For
-- ID_NUMBER, identifier_value is the HMAC of the normalised number (same scheme as
-- visits.id_number_hash) and identifier_display the masked last 4: the full number is never stored.
-- Visitors created under one identifier type are not matched under another (documented, no data
-- migration when an admin switches).
--
-- Grants: none needed. Only columns/indexes on existing tables; entrygate_app already has DML on
-- both tables through the default privileges of `npm run db:setup`.

-- Tenant settings (JSON object; validated by the API with the shared Zod schemas).
ALTER TABLE "tenants" ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "tenants"
  ADD CONSTRAINT "tenants_settings_check" CHECK (jsonb_typeof("settings") = 'object');

-- Visitor identifier: add nullable, backfill from mobile, then enforce NOT NULL.
ALTER TABLE "visitors"
  ADD COLUMN "identifier_type" TEXT NOT NULL DEFAULT 'MOBILE',
  ADD COLUMN "identifier_value" TEXT,
  ADD COLUMN "identifier_display" TEXT;

UPDATE "visitors" SET "identifier_value" = "mobile", "identifier_display" = "mobile";

ALTER TABLE "visitors"
  ALTER COLUMN "identifier_value" SET NOT NULL,
  ALTER COLUMN "identifier_display" SET NOT NULL;

-- Keep the list in sync with VISITOR_IDENTIFIER_TYPES in @entrygate/shared.
ALTER TABLE "visitors"
  ADD CONSTRAINT "visitors_identifier_type_check"
    CHECK ("identifier_type" IN ('MOBILE', 'EMAIL', 'ID_NUMBER', 'CUSTOM')),
  ADD CONSTRAINT "visitors_identifier_value_check" CHECK (length("identifier_value") BETWEEN 1 AND 200);

-- Uniqueness follows the identifier; the contact mobile keeps a plain index (watchlist, search).
DROP INDEX "visitors_tenant_id_mobile_key";
CREATE UNIQUE INDEX "visitors_tenant_id_identifier_type_identifier_value_key"
  ON "visitors"("tenant_id", "identifier_type", "identifier_value");
CREATE INDEX "visitors_tenant_id_mobile_idx" ON "visitors"("tenant_id", "mobile");

COMMENT ON COLUMN "visitors"."identifier_value" IS
  'Canonical identifier for matching; for ID_NUMBER the HMAC-SHA256 of the number (never the number).';
COMMENT ON COLUMN "tenants"."settings" IS
  'Tenant settings until Config Core (step 2), e.g. visitorIdentifier (ADR-024).';
