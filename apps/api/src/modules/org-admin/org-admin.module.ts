/**
 * @file org-admin.module.ts
 * @module org-admin
 *
 * Organisation set-up (ADR-027): the sites & gates editor (`/admin/sites`, `/admin/gates`),
 * roles & permissions (`/admin/roles/*`, `/admin/permissions`) and the employee CSV import
 * (`/admin/employees/import`). Imports AuthModule for the argon2id hasher, so imported PINs use
 * exactly the login parameters.
 */
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { EmployeeImportService } from './employee-import.service.js';
import {
  EmployeeImportController,
  GatesAdminController,
  RolesAdminController,
  SitesAdminController,
} from './org-admin.controller.js';
import { RolesAdminService } from './roles-admin.service.js';
import { SitesAdminService } from './sites-admin.service.js';

/** Sites, gates, roles and employee import administration. */
@Module({
  imports: [AuthModule],
  controllers: [
    SitesAdminController,
    GatesAdminController,
    RolesAdminController,
    EmployeeImportController,
  ],
  providers: [SitesAdminService, RolesAdminService, EmployeeImportService],
})
export class OrgAdminModule {}
