/**
 * @file admin-users.module.ts
 * @module admin-users
 *
 * People administration (ADR-025): staff logins (`/admin/users`, `/admin/roles`,
 * `/admin/sites`) and employees / hosts (`/admin/employees`). Imports AuthModule for the
 * argon2id hasher and session revocation, so new secrets use exactly the login parameters.
 */
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import {
  AdminEmployeesController,
  AdminPeopleOptionsController,
  AdminUsersController,
} from './admin-users.controller.js';
import { EmployeesAdminService } from './employees-admin.service.js';
import { StaffUsersService } from './staff-users.service.js';

/** Staff user and employee administration. */
@Module({
  imports: [AuthModule],
  controllers: [AdminUsersController, AdminPeopleOptionsController, AdminEmployeesController],
  providers: [StaffUsersService, EmployeesAdminService],
})
export class AdminUsersModule {}
