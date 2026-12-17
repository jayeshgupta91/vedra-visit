/**
 * @file app.module.ts
 * @module app
 *
 * Root module of the Entry Gate API. It imports the cross-cutting CommonModule (env, Prisma,
 * RequestContext, validation, errors), the global AuditModule, and every feature module. New
 * feature modules (created with the `new-api-module` skill) are added to `imports` here.
 * AuthModule registers the global JWT and permission guards, so every route of every module
 * requires authentication unless it is marked `@Public()`.
 */
import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module.js';
import { AdminUsersModule } from './modules/admin-users/admin-users.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { OrgModule } from './modules/org/org.module.js';
import { OrgAdminModule } from './modules/org-admin/org-admin.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VisitorTypesModule } from './modules/visitor-types/visitor-types.module.js';
import { VisitorsModule } from './modules/visitors/visitors.module.js';
import { VisitsModule } from './modules/visits/visits.module.js';
import { WatchlistModule } from './modules/watchlist/watchlist.module.js';

/** Root application module. */
@Module({
  imports: [
    CommonModule,
    AuditModule,
    AuthModule,
    UsersModule,
    HealthModule,
    VisitorTypesModule,
    OrgModule,
    FilesModule,
    VisitorsModule,
    VisitsModule,
    ReportsModule,
    SettingsModule,
    AdminUsersModule,
    WatchlistModule,
    OrgAdminModule,
  ],
})
export class AppModule {}
