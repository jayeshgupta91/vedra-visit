-- Full visitor mobile numbers for everyone except the guard (ADR-049).
--
-- New permission `visitor.mobile_view` (PERMISSIONS in @entrygate/shared): with it the API adds
-- the full number (`visitor.mobile`) to visit lists and detail, and the visitor-register export
-- has full numbers instead of `98xxxxxx21`. The default system roles SUPER_ADMIN, ADMIN,
-- SECURITY_ADMIN, HOST and AUDITOR get it; GUARD does not (shared gate devices in public view).
-- Custom roles are left to the tenant's admins (Roles & permissions screen).
--
-- No schema change: this grants the permission to the existing system roles of every tenant
-- (the seed does the same for new tenants from DEFAULT_ROLE_PERMISSIONS). Idempotent.
-- Data changes made by a migration are not in the audit trail (it is written by the API); this
-- file and ADR-049 are their record.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission", "created_at")
SELECT r."tenant_id", r."id", 'visitor.mobile_view', CURRENT_TIMESTAMP
  FROM "roles" r
 WHERE r."is_system"
   AND r."code" IN ('SUPER_ADMIN', 'ADMIN', 'SECURITY_ADMIN', 'HOST', 'AUDITOR')
ON CONFLICT ("role_id", "permission") DO NOTHING;
