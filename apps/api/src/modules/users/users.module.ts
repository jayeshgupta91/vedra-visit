/**
 * @file users.module.ts
 * @module users
 *
 * Users feature module. Step 1: `GET /me` and the tenant-scoped user reads the auth module
 * uses. User administration (CRUD, password/PIN reset) arrives with the admin screens.
 */
import { Module } from '@nestjs/common';
import { MeController } from './me.controller.js';
import { UsersService } from './users.service.js';

/** `/me` and user lookups. */
@Module({
  controllers: [MeController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
