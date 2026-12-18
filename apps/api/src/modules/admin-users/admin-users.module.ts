/**
 * @file admin-users.module.ts
 * @module admin-users
 *
 * People administration (ADR-041): the one Users screen (`/admin/users`, `/admin/roles`,
 * `/admin/sites`), which also keeps the host records of users who receive visitors. Imports
 * AuthModule for the argon2id hasher and session revocation, so new passwords use exactly the
 * login parameters.
 */
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminPeopleOptionsController, AdminUsersController } from './admin-users.controller.js';
import { UsersAdminService } from './users-admin.service.js';

/** User administration. */
@Module({
  imports: [AuthModule],
  controllers: [AdminUsersController, AdminPeopleOptionsController],
  providers: [UsersAdminService],
})
export class AdminUsersModule {}
