/**
 * @file admin-users.controller.ts
 * @module admin-users
 *
 * People administration routes (ADR-025, contracts/admin-users.ts). Thin: validation by the
 * shared Zod schemas, permission by decorator, everything else in the services.
 *
 *   GET  /admin/users                   staff list                 user.manage
 *   POST /admin/users                   create                     user.manage   ADMIN.USER_CREATED
 *   PUT  /admin/users/:id               profile, role, sites       user.manage   ADMIN.USER_UPDATED
 *   POST /admin/users/:id/password      reset password → 204       user.manage   ADMIN.USER_PASSWORD_RESET
 *   POST /admin/users/:id/pin           reset PIN → 204            user.manage   ADMIN.USER_PIN_RESET
 *   POST /admin/users/:id/status        (de)activate               user.manage   ADMIN.USER_(DE|RE)ACTIVATED
 *   POST /admin/users/:id/unlock        clear lockout → 204        user.manage   ADMIN.USER_UNLOCKED
 *   GET  /admin/roles                   assignable roles           user.manage
 *   GET  /admin/sites                   sites for the forms        user.manage | org.manage
 *   GET  /admin/employees               employee list (full phone) org.manage
 *   POST /admin/employees               create (+ HOST login)      org.manage    ADMIN.EMPLOYEE_CREATED
 *   PUT  /admin/employees/:id           update (code immutable)    org.manage    ADMIN.EMPLOYEE_UPDATED
 *   POST /admin/employees/:id/pin       create login / reset PIN   org.manage    ADMIN.USER_CREATED | USER_PIN_RESET
 *   POST /admin/employees/:id/status    (de)activate with login    org.manage    ADMIN.EMPLOYEE_(DE|RE)ACTIVATED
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
  CreateEmployeeSchema,
  CreateStaffUserSchema,
  type EmployeeAdmin,
  EmployeeAdminQuerySchema,
  type EmployeeAdminListResponse,
  ResetPasswordSchema,
  ResetPinSchema,
  type RoleOption,
  SetActiveSchema,
  type SiteOption,
  type StaffUser,
  type StaffUserListResponse,
  StaffUserQuerySchema,
  UpdateEmployeeSchema,
  UpdateStaffUserSchema,
} from '@entrygate/shared';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { EmployeesAdminService } from './employees-admin.service.js';
import { StaffUsersService } from './staff-users.service.js';

/** `GET /admin/users` query. */
class StaffUserQueryDto extends createZodDto(StaffUserQuerySchema) {}
/** `POST /admin/users` body. */
class CreateStaffUserDto extends createZodDto(CreateStaffUserSchema) {}
/** `PUT /admin/users/:id` body. */
class UpdateStaffUserDto extends createZodDto(UpdateStaffUserSchema) {}
/** Password reset body. */
class ResetPasswordDto extends createZodDto(ResetPasswordSchema) {}
/** PIN reset body. */
class ResetPinDto extends createZodDto(ResetPinSchema) {}
/** (De)activation body. */
class SetActiveDto extends createZodDto(SetActiveSchema) {}
/** `GET /admin/employees` query. */
class EmployeeQueryDto extends createZodDto(EmployeeAdminQuerySchema) {}
/** `POST /admin/employees` body. */
class CreateEmployeeDto extends createZodDto(CreateEmployeeSchema) {}
/** `PUT /admin/employees/:id` body. */
class UpdateEmployeeDto extends createZodDto(UpdateEmployeeSchema) {}

/** Staff logins. */
@Controller('admin/users')
@RequirePermission('user.manage')
export class AdminUsersController {
  /** @param users - Service. */
  constructor(private readonly users: StaffUsersService) {}

  /**
   * @param query - Filters.
   * @returns `{ items }`.
   */
  @Get()
  async list(@Query() query: StaffUserQueryDto): Promise<StaffUserListResponse> {
    return { items: await this.users.list(query) };
  }

  /**
   * @param body - New user with at least one login method.
   * @returns The user.
   */
  @Post()
  create(@Body() body: CreateStaffUserDto): Promise<StaffUser> {
    return this.users.create(body);
  }

  /**
   * @param id   - User id.
   * @param body - Profile, role, sites.
   * @returns The user.
   */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateStaffUserDto): Promise<StaffUser> {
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
   * @param body - `{ pin }`.
   */
  @Post(':id/pin')
  @HttpCode(HttpStatus.NO_CONTENT)
  resetPin(@Param('id', UuidParam) id: string, @Body() body: ResetPinDto): Promise<void> {
    return this.users.resetPin(id, body.pin);
  }

  /**
   * @param id   - User id.
   * @param body - `{ isActive }`.
   * @returns The user.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: SetActiveDto): Promise<StaffUser> {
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
  constructor(private readonly users: StaffUsersService) {}

  /** @returns Roles a tenant admin may assign (no SUPER_ADMIN, no HOST). */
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

/** Employees (hosts). */
@Controller('admin/employees')
@RequirePermission('org.manage')
export class AdminEmployeesController {
  /** @param employees - Service. */
  constructor(private readonly employees: EmployeesAdminService) {}

  /**
   * @param query - Filters.
   * @returns `{ items }`.
   */
  @Get()
  async list(@Query() query: EmployeeQueryDto): Promise<EmployeeAdminListResponse> {
    return { items: await this.employees.list(query) };
  }

  /**
   * @param body - New employee, optionally with a PIN for the host login.
   * @returns The employee.
   */
  @Post()
  create(@Body() body: CreateEmployeeDto): Promise<EmployeeAdmin> {
    return this.employees.create(body);
  }

  /**
   * @param id   - Employee id.
   * @param body - Everything but the code.
   * @returns The employee.
   */
  @Put(':id')
  update(
    @Param('id', UuidParam) id: string,
    @Body() body: UpdateEmployeeDto,
  ): Promise<EmployeeAdmin> {
    return this.employees.update(id, body);
  }

  /**
   * @param id   - Employee id.
   * @param body - `{ pin }`.
   */
  @Post(':id/pin')
  @HttpCode(HttpStatus.NO_CONTENT)
  setPin(@Param('id', UuidParam) id: string, @Body() body: ResetPinDto): Promise<void> {
    return this.employees.setPin(id, body.pin);
  }

  /**
   * @param id   - Employee id.
   * @param body - `{ isActive }`.
   * @returns The employee.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(
    @Param('id', UuidParam) id: string,
    @Body() body: SetActiveDto,
  ): Promise<EmployeeAdmin> {
    return this.employees.setActive(id, body.isActive);
  }
}
