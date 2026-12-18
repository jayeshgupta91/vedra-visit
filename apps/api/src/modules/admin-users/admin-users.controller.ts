/**
 * @file admin-users.controller.ts
 * @module admin-users
 *
 * The admin Users screen routes (ADR-041, contracts/admin-users.ts). Thin: validation by the
 * shared Zod schemas, permission by decorator, everything else in UsersAdminService. The host
 * record of a user who receives visitors is kept in step by the service; there are no separate
 * employee routes any more (the CSV import lives in org-admin).
 *
 *   GET  /admin/users                   list                       user.manage
 *   POST /admin/users                   create                     user.manage   ADMIN.USER_CREATED (+ EMPLOYEE_CREATED)
 *   PUT  /admin/users/:id               profile, role, sites, host user.manage   ADMIN.USER_UPDATED (+ EMPLOYEE_*)
 *   POST /admin/users/:id/password      set/reset password → 204   user.manage   ADMIN.USER_PASSWORD_RESET
 *   POST /admin/users/:id/status        (de)activate               user.manage   ADMIN.USER_(DE|RE)ACTIVATED
 *   POST /admin/users/:id/unlock        clear lockout → 204        user.manage   ADMIN.USER_UNLOCKED
 *   GET  /admin/roles                   assignable roles           user.manage
 *   GET  /admin/sites                   sites for the forms        user.manage | org.manage
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  type AdminUser,
  type AdminUserListResponse,
  AdminUserQuerySchema,
  CreateAdminUserSchema,
  ResetPasswordSchema,
  type RoleOption,
  SetActiveSchema,
  type SiteOption,
  UpdateAdminUserSchema,
} from '@entrygate/shared';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { UsersAdminService } from './users-admin.service.js';

/** `GET /admin/users` query. */
class AdminUserQueryDto extends createZodDto(AdminUserQuerySchema) {}
/** `POST /admin/users` body. */
class CreateAdminUserDto extends createZodDto(CreateAdminUserSchema) {}
/** `PUT /admin/users/:id` body. */
class UpdateAdminUserDto extends createZodDto(UpdateAdminUserSchema) {}
/** Password reset body. */
class ResetPasswordDto extends createZodDto(ResetPasswordSchema) {}
/** (De)activation body. */
class SetActiveDto extends createZodDto(SetActiveSchema) {}

/** Users. */
@Controller('admin/users')
@RequirePermission('user.manage')
export class AdminUsersController {
  /** @param users - Service. */
  constructor(private readonly users: UsersAdminService) {}

  /**
   * @param query - Filters.
   * @returns `{ items }`.
   */
  @Get()
  async list(@Query() query: AdminUserQueryDto): Promise<AdminUserListResponse> {
    return { items: await this.users.list(query) };
  }

  /**
   * @param body - New user.
   * @returns The user.
   */
  @Post()
  create(@Body() body: CreateAdminUserDto): Promise<AdminUser> {
    return this.users.create(body);
  }

  /**
   * @param id   - User id.
   * @param body - Profile, role, sites, host details.
   * @returns The user.
   */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateAdminUserDto): Promise<AdminUser> {
    return this.users.update(id, body);
  }

  /**
   * @param id   - User id.
   * @param body - `{ password }`.
   */
  @Post(':id/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  resetPassword(@Param('id', UuidParam) id: string, @Body() body: ResetPasswordDto): Promise<void> {
    return this.users.resetPassword(id, body.password);
  }

  /**
   * @param id   - User id.
   * @param body - `{ isActive }`.
   * @returns The user.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: SetActiveDto): Promise<AdminUser> {
    return this.users.setActive(id, body.isActive);
  }

  /** @param id - User id. */
  @Post(':id/unlock')
  @HttpCode(HttpStatus.NO_CONTENT)
  unlock(@Param('id', UuidParam) id: string): Promise<void> {
    return this.users.unlock(id);
  }
}

/** Option lists of the people forms. */
@Controller('admin')
export class AdminPeopleOptionsController {
  /** @param users - Service. */
  constructor(private readonly users: UsersAdminService) {}

  /** @returns Roles a tenant admin may assign (HOST included, never SUPER_ADMIN). */
  @Get('roles')
  @RequirePermission('user.manage')
  roles(): Promise<RoleOption[]> {
    return this.users.assignableRoles();
  }

  /** @returns Active sites. */
  @Get('sites')
  @RequireAnyPermission('user.manage', 'org.manage')
  sites(): Promise<SiteOption[]> {
    return this.users.activeSites();
  }
}
