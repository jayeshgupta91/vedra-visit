-- Migration: approval_chains (ROADMAP Step 5, ADR-034)
--
-- Why: multi-step approval chains need ROLE and USER steps, which have no approver employee,
-- and "any-of" steps (the host OR reception), which have several open rows at once.
--   1. approvals.approver_employee_id becomes nullable; a CHECK keeps it required for HOST and
--      HOST_MANAGER steps (the only kinds that are about an employee).
--   2. The partial unique index "one PENDING approval per visit" (demo track) is replaced by
--      "one PENDING row per visit, step and approver identity". That still blocks a double
--      insert of the same approver (router re-runs) while allowing an any-of step. "Only one
--      step open at a time" is enforced by the approval engine, which locks the visit row
--      (SELECT … FOR UPDATE) before opening or closing steps.
-- Existing rows all have approver_employee_id set and approver_type HOST, so both constraints
-- hold for them; no data change is needed. Grants: no new table (default privileges apply).

-- AlterTable
ALTER TABLE "approvals" ALTER COLUMN "approver_employee_id" DROP NOT NULL;

-- HOST / HOST_MANAGER steps always name the employee whose login decides.
ALTER TABLE "approvals"
  ADD CONSTRAINT "approvals_approver_employee_check"
    CHECK ("approver_type" NOT IN ('HOST', 'HOST_MANAGER') OR "approver_employee_id" IS NOT NULL);

DROP INDEX "approvals_one_pending_per_visit";

-- One open row per visit + step + approver (employee, user or role, whichever identifies it).
CREATE UNIQUE INDEX "approvals_one_pending_per_approver"
  ON "approvals" (
    "visit_id",
    "step_index",
    "approver_type",
    (COALESCE("approver_employee_id"::text, "approver_user_id"::text, "approver_role_code"))
  )
  WHERE "status" = 'PENDING';

-- "Open approvals of this visit" (decision, timeout, cancel) is the hot path.
CREATE INDEX "approvals_pending_by_visit" ON "approvals" ("visit_id") WHERE "status" = 'PENDING';
