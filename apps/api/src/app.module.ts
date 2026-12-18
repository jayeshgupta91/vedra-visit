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
import { ApprovalPoliciesModule } from './modules/approval-policies/approval-policies.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BundlesModule } from './modules/bundles/bundles.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { ConfigStudioModule } from './modules/config-studio/config-studio.module.js';
import { EventsModule } from './modules/events/events.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { OrgModule } from './modules/org/org.module.js';
import { OrgAdminModule } from './modules/org-admin/org-admin.module.js';
import { PwaModule } from './modules/pwa/pwa.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { SchedulerModule } from './modules/scheduler/scheduler.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VisitorTypesModule } from './modules/visitor-types/visitor-types.module.js';
import { VisitorsModule } from './modules/visitors/visitors.module.js';
import { VisitsModule } from './modules/visits/visits.module.js';
import { InvitesModule } from './modules/invites/invites.module.js';
import { WatchlistModule } from './modules/watchlist/watchlist.module.js';

/** Root application module. */
@Module({
  imports: [
    CommonModule,
    AuditModule,
    EventsModule,
    ConfigModule,
    // Scheduler and notifications are global: visits, jobs and approvals all enqueue through them.
    SchedulerModule,
    NotificationsModule,
    AuthModule,
    UsersModule,
    HealthModule,
    VisitorTypesModule,
    OrgModule,
    FilesModule,
    VisitorsModule,
    VisitsModule,
    // Pre-registration (Phase 2 Step 8, ADR-038); also imported by VisitsModule.
    InvitesModule,
    ReportsModule,
    SettingsModule,
    AdminUsersModule,
    WatchlistModule,
    OrgAdminModule,
    ConfigStudioModule,
    // ROADMAP Steps 5–7 (ADR-034).
    ApprovalPoliciesModule,
    MaintenanceModule,
    BundlesModule,
    PwaModule,
  ],
})
export class AppModule {}
