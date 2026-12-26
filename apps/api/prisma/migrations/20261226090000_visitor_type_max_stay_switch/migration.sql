-- Maximum stay can be switched off per visitor type (ADR-065).
--
-- Off: a visit of this type is admitted without `visits.expected_out_at`, so it is never shown or
-- flagged as overstay. `max_duration_minutes` keeps its value, so switching on again restores it.
-- Default true: existing types behave as before; no backfill. Grants: none needed (entrygate_app
-- already has DML on visitor_types through the default privileges of db:setup).

-- AlterTable
ALTER TABLE "visitor_types" ADD COLUMN     "max_stay_enabled" BOOLEAN NOT NULL DEFAULT true;
