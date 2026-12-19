/**
 * @file org-admin.controller.ts
 * @module org-admin
 *
 * Organisation set-up routes (ADR-027, contracts/org-admin.ts). Thin: validation by the shared
 * Zod schemas, permission by decorator, everything else in the services.
 *
 *   GET    /admin/sites/tree              sites + gates (incl. inactive)  org.manage
 *   POST   /admin/sites                   create site                     org.manage   ADMIN.SITE_CREATED
 *   PUT    /admin/sites/:id               name, address, time zone        org.manage   ADMIN.SITE_UPDATED
 *   POST   /admin/sites/:id/status        (de)activate                    org.manage   ADMIN.SITE_(DE|RE)ACTIVATED
 *   POST   /admin/sites/:siteId/gates     create gate                     org.manage   ADMIN.GATE_CREATED
 *   PUT    /admin/gates/:id               name                            org.manage   ADMIN.GATE_UPDATED
 *   POST   /admin/gates/:id/status        (de)activate                    org.manage   ADMIN.GATE_(DE|RE)ACTIVATED
 *   GET    /admin/roles/all               every role with permissions     user.manage
 *   GET    /admin/permissions             the permission catalogue        user.manage
 *   POST   /admin/roles                   create custom role              user.manage  ADMIN.ROLE_CREATED
 *   PUT    /admin/roles/:id               name, description, permissions  user.manage  ADMIN.ROLE_UPDATED
 *   DELETE /admin/roles/:id               delete unused custom role → 204 user.manage  ADMIN.ROLE_DELETED
 *   POST   /admin/employees/import        Import users (dry run or apply) user.manage  ADMIN.EMPLOYEES_IMPORTED
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  CreateGateSchema,
  CreateRoleSchema,
  CreateSiteSchema,
  EmployeeImportRequestSchema,
  type EmployeeImportResult,
  type GateAdmin,
  type PermissionInfo,
  type RoleAdmin,
  type RoleAdminListResponse,
  SetActiveSchema,
  type SiteAdmin,
  type SiteTreeResponse,
  UpdateGateSchema,
  UpdateRoleSchema,
  UpdateSiteSchema,
} from '@entrygate/shared';
import { z } from 'zod';
import { RequirePermission } from '../../common/auth/auth.decorators.js';
import { HeavyJobGate } from '../../common/concurrency/heavy-job.gate.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { EmployeeImportService } from './employee-import.service.js';
import { RolesAdminService } from './roles-admin.service.js';
import { SitesAdminService } from './sites-admin.service.js';

/** `POST /admin/sites` body. */
class CreateSiteDto extends createZodDto(CreateSiteSchema) {}
/** `PUT /admin/sites/:id` body. */
class UpdateSiteDto extends createZodDto(UpdateSiteSchema) {}
/** `POST /admin/sites/:siteId/gates` body. */
class CreateGateDto extends createZodDto(CreateGateSchema) {}
/** `PUT /admin/gates/:id` body. */
class UpdateGateDto extends createZodDto(UpdateGateSchema) {}
/** (De)activation body. */
class SetActiveDto extends createZodDto(SetActiveSchema) {}
/** `POST /admin/roles` body. */
class CreateRoleDto extends createZodDto(CreateRoleSchema) {}
/** `PUT /admin/roles/:id` body. */
class UpdateRoleDto extends createZodDto(UpdateRoleSchema) {}

/**
 * `POST /admin/employees/import` body. The row cap is lifted here so that an oversized file gets
 * the contract's 400 IMPORT_TOO_LARGE from the service instead of a generic VALIDATION_FAILED;
 * the request size stays bounded by the JSON body limit (app.setup.ts).
 */
class EmployeeImportDto extends createZodDto(
  EmployeeImportRequestSchema.extend({
    rows: z.array(z.record(z.string(), z.string().max(500))).min(1),
  }),
) {}

/** Sites and their gates. */
@Controller('admin/sites')
@RequirePermission('org.manage')
export class SitesAdminController {
  /** @param sites - Service. */
  constructor(private readonly sites: SitesAdminService) {}

  /** @returns `{ items }`: every site with its gates. */
  @Get('tree')
  async tree(): Promise<SiteTreeResponse> {
    return { items: await this.sites.tree() };
  }

  /**
   * @param body - New site.
   * @returns The site.
   */
  @Post()
  create(@Body() body: CreateSiteDto): Promise<SiteAdmin> {
    return this.sites.createSite(body);
  }

  /**
   * @param id   - Site id.
   * @param body - Name, address, time zone.
   * @returns The site.
   */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateSiteDto): Promise<SiteAdmin> {
    return this.sites.updateSite(id, body);
  }

  /**
   * @param id   - Site id.
   * @param body - `{ isActive }`.
   * @returns The site.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: SetActiveDto): Promise<SiteAdmin> {
    return this.sites.setSiteActive(id, body.isActive);
  }

  /**
   * @param siteId - Site id.
   * @param body   - New gate.
   * @returns The gate.
   */
  @Post(':siteId/gates')
  createGate(
    @Param('siteId', UuidParam) siteId: string,
    @Body() body: CreateGateDto,
  ): Promise<GateAdmin> {
    return this.sites.createGate(siteId, body);
  }
}

/** Gates. */
@Controller('admin/gates')
@RequirePermission('org.manage')
export class GatesAdminController {
  /** @param sites - Service. */
  constructor(private readonly sites: SitesAdminService) {}

  /**
   * @param id   - Gate id.
   * @param body - `{ name }`.
   * @returns The gate.
   */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateGateDto): Promise<GateAdmin> {
    return this.sites.updateGate(id, body);
  }

  /**
   * @param id   - Gate id.
   * @param body - `{ isActive }`.
   * @returns The gate.
   */
  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: SetActiveDto): Promise<GateAdmin> {
    return this.sites.setGateActive(id, body.isActive);
  }
}

/** Roles and the permission catalogue. */
@Controller('admin')
@RequirePermission('user.manage')
export class RolesAdminController {
  /** @param roles - Service. */
  constructor(private readonly roles: RolesAdminService) {}

  /** @returns `{ items }`: every role, system ones included. */
  @Get('roles/all')
  async list(): Promise<RoleAdminListResponse> {
    return { items: await this.roles.list() };
  }

  /** @returns The permission catalogue. */
  @Get('permissions')
  permissions(): PermissionInfo[] {
    return this.roles.permissions();
  }

  /**
   * @param body - New custom role.
   * @returns The role.
   */
  @Post('roles')
  create(@Body() body: CreateRoleDto): Promise<RoleAdmin> {
    return this.roles.create(body);
  }

  /**
   * @param id   - Role id.
   * @param body - Name, description, permissions.
   * @returns The role.
   */
  @Put('roles/:id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateRoleDto): Promise<RoleAdmin> {
    return this.roles.update(id, body);
  }

  /** @param id - Role id. */
  @Delete('roles/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', UuidParam) id: string): Promise<void> {
    return this.roles.remove(id);
  }
}

/**
 * "Import users" CSV (ADR-041). `user.manage`, the Users screen's permission: every row creates
 * or updates a user, so it must not be reachable with `org.manage` alone.
 */
@Controller('admin/employees')
@RequirePermission('user.manage')
export class EmployeeImportController {
  /**
   * @param importer - Service.
   * @param heavy    - One import per tenant at a time (SECURITY_PLAN A4).
   */
  constructor(
    private readonly importer: EmployeeImportService,
    private readonly heavy: HeavyJobGate,
  ) {}

  /**
   * @param body - Mode, dryRun and the rows.
   * @returns Per-row results and counts (200 also when rows have errors: it is a report).
   */
  @Post('import')
  @HttpCode(HttpStatus.OK)
  import(@Body() body: EmployeeImportDto): Promise<EmployeeImportResult> {
    return this.heavy.run('USER_IMPORT', () => this.importer.import(body));
  }
}
