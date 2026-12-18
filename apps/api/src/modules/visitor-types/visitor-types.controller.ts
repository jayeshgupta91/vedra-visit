/**
 * @file visitor-types.controller.ts
 * @module visitor-types
 *
 * Visitor type routes (DEMO_PLAN §3, contracts/visits.ts):
 *   GET  /visitor-types                    active types + published form   visit.checkin | visit.view | invite.*
 *   GET  /admin/visitor-types              all types                       config.manage
 *   POST /admin/visitor-types              create (form v1 included)       config.manage
 *   PUT  /admin/visitor-types/:id          update settings                 config.manage
 *   PUT  /admin/visitor-types/:id/form     publish a new form version      config.manage
 */
import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { PublishFormSchema, type VisitorType, VisitorTypeUpsertSchema } from '@entrygate/shared';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { VisitorTypesService } from './visitor-types.service.js';

/** Body of create/update. */
class VisitorTypeUpsertDto extends createZodDto(VisitorTypeUpsertSchema) {}
/** Body of form publish. */
class PublishFormDto extends createZodDto(PublishFormSchema) {}

/** Visitor types for the gate. */
@Controller('visitor-types')
export class VisitorTypesController {
  /** @param types - Service. */
  constructor(private readonly types: VisitorTypesService) {}

  /**
   * @returns Active types with their published form, in display order. The invite
   * permissions are allowed too: a host picks the visitor type when pre-registering
   * (Step 8, ADR-038).
   */
  @Get()
  @RequireAnyPermission('visit.checkin', 'visit.view', 'invite.create', 'invite.manage')
  list(): Promise<VisitorType[]> {
    return this.types.list(false);
  }
}

/** Visitor type administration (Config Studio). */
@Controller('admin/visitor-types')
@RequirePermission('config.manage')
export class AdminVisitorTypesController {
  /** @param types - Service. */
  constructor(private readonly types: VisitorTypesService) {}

  /** @returns All types, including inactive ones. */
  @Get()
  list(): Promise<VisitorType[]> {
    return this.types.list(true);
  }

  /**
   * @param body - Settings.
   * @returns The new type. Audited `CONFIG.VISITOR_TYPE_CREATED`.
   */
  @Post()
  create(@Body() body: VisitorTypeUpsertDto): Promise<VisitorType> {
    return this.types.create(body);
  }

  /**
   * @param id   - Type id.
   * @param body - Settings.
   * @returns The updated type. Audited `CONFIG.VISITOR_TYPE_UPDATED`.
   */
  @Put(':id')
  update(
    @Param('id', UuidParam) id: string,
    @Body() body: VisitorTypeUpsertDto,
  ): Promise<VisitorType> {
    return this.types.update(id, body);
  }

  /**
   * @param id   - Type id.
   * @param body - `{ definition }`.
   * @returns The type with the new form. Audited `CONFIG.FORM_PUBLISHED`.
   */
  @Put(':id/form')
  publishForm(
    @Param('id', UuidParam) id: string,
    @Body() body: PublishFormDto,
  ): Promise<VisitorType> {
    return this.types.publishForm(id, body.definition);
  }
}
