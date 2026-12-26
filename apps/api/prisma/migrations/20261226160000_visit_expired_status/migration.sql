-- Migration: visit_expired_status
--
-- Why:
--   1. visits.status gains EXPIRED (VISIT_STATUSES in @entrygate/shared): a visitor who waited at
--      the gate and got no answer by the end of the site's day. Until now such a visit stayed
--      PENDING_APPROVAL for ever: on the gate's waiting list, blocking the closing of a site and
--      never anonymised. Set only by the PENDING_EXPIRY job (config visit.expirePendingAtDayEnd).
--   2. Photos are now shown only to people of a site where the visitor has a visit, so every
--      photo request looks up visits and visitors by photo; both columns get an index.
--
-- No row is changed here: the job closes old waiting visits on its next run. The other checks on
-- visits hold for EXPIRED as they are: no check-in / check-out time is needed, consent was given at
-- the gate (visits_consent_presence_check), and invite_id may be set or not. The new job type
-- needs no change (scheduled_tasks.type is checked by format only). No new table, no grants.

ALTER TABLE "visits" DROP CONSTRAINT "visits_status_check";
ALTER TABLE "visits" ADD CONSTRAINT "visits_status_check" CHECK ("status" IN
  ('INVITED', 'PENDING_APPROVAL', 'CHECKED_IN', 'CHECKED_OUT', 'REJECTED', 'BLOCKED',
   'CANCELLED', 'NO_SHOW', 'EXPIRED'));

-- CreateIndex
CREATE INDEX "visitors_tenant_id_photo_file_id_idx" ON "visitors"("tenant_id", "photo_file_id");

-- CreateIndex
CREATE INDEX "visits_tenant_id_photo_file_id_idx" ON "visits"("tenant_id", "photo_file_id");
