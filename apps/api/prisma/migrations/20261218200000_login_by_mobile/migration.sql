-- One login (ADR-041): email OR mobile number + password; PIN login removed.
-- Why: the mobile number becomes a sign-in identifier like the email, so it must be unique per
-- tenant (NULLs never collide in a Postgres unique index, so "unique when present" needs no
-- partial index), and login looks it up across tenants before the tenant is known (plain index,
-- like users.email). The API stores it normalised (10 digits). Plain DDL, no backfill: live
-- installs start from a fresh database. users.pin_hash stays (unused) so nothing is dropped.

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_phone_key" ON "users"("tenant_id", "phone");

-- CreateIndex
CREATE INDEX "users_phone_idx" ON "users"("phone");
