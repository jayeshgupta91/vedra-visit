/**
 * @file org-admin.module.ts
 * @module org-admin
 *
 * Organisation set-up (ADR-027): the sites & gates editor (`/admin/sites`, `/admin/gates`),
 * roles & permissions (`/admin/roles/*`, `/admin/permissions`) and the "Import users" CSV
 * (`/admin/employees/import`, ADR-041).
 */
import { Module } from '@nestjs/common';
import { EmployeeImportService } from './employee-import.service.js';
import {
  EmployeeImportController,
  GatesAdminController,
  RolesAdminController,
  SitesAdminController,
} from './org-admin.controller.js';
import { RolesAdminService } from './roles-admin.service.js';
import { SitesAdminService } from './sites-admin.service.js';

/** Sites, gates, roles and user import administration. */
@Module({
  controllers: [
    SitesAdminController,
    GatesAdminController,
    RolesAdminController,
    EmployeeImportController,
  ],
  providers: [SitesAdminService, RolesAdminService, EmployeeImportService],
})
export class OrgAdminModule {}
