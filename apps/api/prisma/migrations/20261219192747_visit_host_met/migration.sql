-- "Met host": the host confirms in the app that the visitor has met them (ADR-050).
--
-- `POST /visits/:id/met` (only the visit's own host, only while CHECKED_IN, config
-- `visit.hostConfirmsMeeting`, audited VISIT.HOST_MET) sets both columns once; nothing clears
-- them. The guard sees "Met host · 11:42" / "Not met yet" on Inside now, the visit drawer and
-- check-out, and the visitor register export has a "Met host" column.
--
-- Not personal data (a time and a staff user id), so anonymisation leaves them alone. The user
-- FK is SET NULL like check_in_by / check_out_by / override_by. New nullable columns: existing
-- rows read as "not confirmed"; no backfill. Grants: none needed (entrygate_app already has DML
-- on visits through the default privileges of db:setup).

-- AlterTable
ALTER TABLE "visits" ADD COLUMN     "host_met_at" TIMESTAMPTZ(3),
ADD COLUMN     "host_met_by" UUID;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_host_met_by_fkey" FOREIGN KEY ("host_met_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Who confirmed without when is impossible. (The reverse can happen: the user row may be
-- deleted later, which SET NULLs host_met_by and keeps the time.)
ALTER TABLE "visits" ADD CONSTRAINT "visits_host_met_by_needs_at_check"
  CHECK ("host_met_by" IS NULL OR "host_met_at" IS NOT NULL);
