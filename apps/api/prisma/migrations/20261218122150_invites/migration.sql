-- Migration: invites (Phase 2 Step 8, pre-registration; ADR-038)
--
-- Why: a host can now say "these people come tomorrow between 10 and 12". The invite is one row
-- in the new `invites` table; each person is ONE `visits` row with status INVITED and
-- `invite_id` set, so the arrival at the gate turns that very row into the normal check-in
-- (same form, flow, photo, watchlist, badge) and the history stays one record.
--
--   - invites: window, purpose, note for the guard, status (ACTIVE|COMPLETED|EXPIRED|CANCELLED).
--     No token or link columns: nothing is sent to the visitor in this step (scope decision of
--     2026-12-18, ADR-038).
--   - visits.invite_id + invitee_name/mobile/company/email: what the host typed for the person
--     (the guard's expected list shows it; the visitor row keeps its own name for repeat
--     visitors). Personal data, so anonymisation must clear it (CHECK below).
--   - visits.consent_text_hash / consent_at become nullable ONLY for an invited person who never
--     reached the gate: nobody consented yet and we do not fake a consent (CHECK below).
--   - visits.status gains CANCELLED (host took the person off) and NO_SHOW (window + late grace
--     passed; set by the INVITE_EXPIRY job). Keep in sync with VISIT_STATUSES (@entrygate/shared).
--   - New permissions invite.create / invite.manage are granted to the existing system roles of
--     every tenant (the seed does the same for new tenants from DEFAULT_ROLE_PERMISSIONS).
--
-- Grants: `invites` is an ordinary table; the default privileges set by db:setup give
-- entrygate_app DML on it (no append-only rules apply).

-- AlterTable
ALTER TABLE "visits" ADD COLUMN     "invite_id" UUID,
ADD COLUMN     "invitee_company" TEXT,
ADD COLUMN     "invitee_email" TEXT,
ADD COLUMN     "invitee_mobile" TEXT,
ADD COLUMN     "invitee_name" TEXT,
ALTER COLUMN "consent_text_hash" DROP NOT NULL,
ALTER COLUMN "consent_at" DROP NOT NULL;

-- CreateTable
CREATE TABLE "invites" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "gate_id" UUID,
    "visitor_type_id" UUID NOT NULL,
    "host_employee_id" UUID NOT NULL,
    "created_by" UUID,
    "expected_from" TIMESTAMPTZ(3) NOT NULL,
    "expected_to" TIMESTAMPTZ(3) NOT NULL,
    "purpose" TEXT NOT NULL,
    "purpose_item_id" UUID,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "visitor_count" INTEGER NOT NULL,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "invites_tenant_id_site_id_expected_from_idx" ON "invites"("tenant_id", "site_id", "expected_from");

-- CreateIndex
CREATE INDEX "invites_tenant_id_host_employee_id_expected_from_idx" ON "invites"("tenant_id", "host_employee_id", "expected_from");

-- CreateIndex
CREATE INDEX "invites_tenant_id_status_expected_to_idx" ON "invites"("tenant_id", "status", "expected_to");

-- CreateIndex
CREATE INDEX "visits_tenant_id_invite_id_idx" ON "visits"("tenant_id", "invite_id");

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_invite_id_fkey" FOREIGN KEY ("invite_id") REFERENCES "invites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_gate_id_fkey" FOREIGN KEY ("gate_id") REFERENCES "gates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_visitor_type_id_fkey" FOREIGN KEY ("visitor_type_id") REFERENCES "visitor_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_host_employee_id_fkey" FOREIGN KEY ("host_employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_purpose_item_id_fkey" FOREIGN KEY ("purpose_item_id") REFERENCES "lookup_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Hand-written: CHECK constraints, status lists, permissions ─────────────────────────────

-- Invite code lists and invariants (text + CHECK, ADR-014; INVITE_STATUSES in @entrygate/shared).
ALTER TABLE "invites"
  ADD CONSTRAINT "invites_status_check"
    CHECK ("status" IN ('ACTIVE', 'COMPLETED', 'EXPIRED', 'CANCELLED')),
  ADD CONSTRAINT "invites_window_check" CHECK ("expected_to" > "expected_from"),
  -- INVITE_MAX_VISITORS = 20 (the setting invite.maxVisitorsPerInvite may only lower it).
  ADD CONSTRAINT "invites_visitor_count_check" CHECK ("visitor_count" BETWEEN 1 AND 20),
  -- cancelled_at is the "cancelled by the host" fact; an invite whose people were all cancelled
  -- one by one is also CANCELLED (deriveInviteStatus) and then has cancelled_at too.
  ADD CONSTRAINT "invites_cancelled_check"
    CHECK (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL));

-- The ACTIVE invites whose window has ended are what the INVITE_EXPIRY job scans every few
-- minutes; a partial index keeps that scan tiny however many old invites exist.
CREATE INDEX "invites_active_expected_to_idx" ON "invites"("tenant_id", "expected_to")
  WHERE "status" = 'ACTIVE';

-- Visit statuses: + CANCELLED, NO_SHOW (VISIT_STATUSES).
ALTER TABLE "visits" DROP CONSTRAINT "visits_status_check";
ALTER TABLE "visits" ADD CONSTRAINT "visits_status_check" CHECK ("status" IN
  ('INVITED', 'PENDING_APPROVAL', 'CHECKED_IN', 'CHECKED_OUT', 'REJECTED', 'BLOCKED',
   'CANCELLED', 'NO_SHOW'));

ALTER TABLE "visits"
  -- Consent is recorded at the gate. Only an invited person who never got there has none.
  ADD CONSTRAINT "visits_consent_presence_check" CHECK (
    ("consent_at" IS NOT NULL AND "consent_text_hash" IS NOT NULL)
    OR ("invite_id" IS NOT NULL AND "status" IN ('INVITED', 'CANCELLED', 'NO_SHOW')
        AND "consent_at" IS NULL AND "consent_text_hash" IS NULL)),
  -- INVITED / CANCELLED / NO_SHOW only exist for invited people.
  ADD CONSTRAINT "visits_invite_status_check"
    CHECK ("status" NOT IN ('INVITED', 'CANCELLED', 'NO_SHOW') OR "invite_id" IS NOT NULL),
  -- The invitee columns are set together with invite_id (name and mobile are required).
  ADD CONSTRAINT "visits_invitee_presence_check" CHECK (
    "invite_id" IS NULL
    OR "anonymised_at" IS NOT NULL
    OR ("invitee_name" IS NOT NULL AND "invitee_mobile" IS NOT NULL)),
  -- Anonymised = the host-typed personal data is gone too (same rule as custom_data).
  ADD CONSTRAINT "visits_invitee_anonymised_check" CHECK (
    "anonymised_at" IS NULL OR (
      "invitee_name" IS NULL AND "invitee_mobile" IS NULL
      AND "invitee_company" IS NULL AND "invitee_email" IS NULL));

-- New permissions for the existing system roles of every tenant (DEFAULT_ROLE_PERMISSIONS):
-- SUPER_ADMIN, ADMIN, SECURITY_ADMIN get both; HOST gets invite.create. Idempotent.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission", "created_at")
SELECT r."tenant_id", r."id", p."permission", CURRENT_TIMESTAMP
  FROM "roles" r
  JOIN (VALUES
          ('SUPER_ADMIN', 'invite.create'), ('SUPER_ADMIN', 'invite.manage'),
          ('ADMIN', 'invite.create'), ('ADMIN', 'invite.manage'),
          ('SECURITY_ADMIN', 'invite.create'), ('SECURITY_ADMIN', 'invite.manage'),
          ('HOST', 'invite.create')
       ) AS p("role_code", "permission") ON p."role_code" = r."code"
 WHERE r."is_system"
ON CONFLICT ("role_id", "permission") DO NOTHING;

COMMENT ON TABLE "invites" IS 'Pre-registrations (Step 8, ADR-038); one INVITED visit per person (visits.invite_id).';
COMMENT ON COLUMN "visits"."invite_id" IS 'The invite that created this visit (INVITED until arrival), NULL for a walk-in.';
