/**
 * @file config-studio.controller.ts
 * @module config-studio
 *
 * Config Studio routes (ROADMAP Step 3, ADR-032). Thin: validation via Zod DTOs, permission via
 * decorators, logic in the services. Contracts: packages/shared/src/contracts/flows.ts,
 * badges.ts, lookups.ts, labels.ts, config.ts (rollback).
 *
 *   GET    /admin/forms/:visitorTypeId              config.manage
 *   PUT    /admin/forms/:visitorTypeId/draft        config.manage   CONFIG.FORM_DRAFT_SAVED
 *   DELETE /admin/forms/:visitorTypeId/draft        config.manage   CONFIG.FORM_DRAFT_DISCARDED
 *   POST   /admin/forms/:visitorTypeId/publish      config.manage   CONFIG.FORM_PUBLISHED
 *   GET    /admin/forms/:visitorTypeId/versions     config.manage
 *   GET    /admin/checkin-flows                     config.manage
 *   POST   /admin/checkin-flows                     config.manage   CONFIG.FLOW_CREATED
 *   PUT    /admin/checkin-flows/:id/draft           config.manage   CONFIG.FLOW_DRAFT_SAVED
 *   DELETE /admin/checkin-flows/:id/draft           config.manage   CONFIG.FLOW_DRAFT_DISCARDED
 *   POST   /admin/checkin-flows/:id/publish         config.manage   CONFIG.FLOW_PUBLISHED
 *   POST   /admin/checkin-flows/:id/status          config.manage   CONFIG.FLOW_ACTIVATED/DEACTIVATED
 *   GET    /admin/checkin-flows/:id/versions        config.manage
 *   GET    /checkin-flow?visitorTypeId=             visit.checkin
 *   GET    /admin/badge-templates                   config.manage
 *   POST   /admin/badge-templates                   config.manage   CONFIG.BADGE_TEMPLATE_CREATED
 *   PUT    /admin/badge-templates/:id               config.manage   CONFIG.BADGE_TEMPLATE_UPDATED
 *   POST   /admin/badge-templates/:id/default       config.manage   CONFIG.BADGE_TEMPLATE_DEFAULT_CHANGED
 *   POST   /admin/badge-templates/:id/status        config.manage   CONFIG.BADGE_TEMPLATE_(DE)ACTIVATED
 *   GET    /badge-template?visitorTypeId=           visit.checkin | visit.view
 *   GET    /admin/lookups                           config.manage
 *   GET    /admin/lookups/:id                       config.manage
 *   POST   /admin/lookups                           config.manage   CONFIG.LOOKUP_LIST_CREATED
 *   PUT    /admin/lookups/:id                       config.manage   CONFIG.LOOKUP_LIST_UPDATED
 *   POST   /admin/lookups/:id/items                 config.manage   CONFIG.LOOKUP_ITEM_CREATED
 *   PUT    /admin/lookups/:id/items/:itemId         config.manage   CONFIG.LOOKUP_ITEM_UPDATED
 *   GET    /admin/labels?locale=                    config.manage
 *   PUT    /admin/labels                            config.manage   CONFIG.LABEL_SET
 *   DELETE /admin/labels/:locale/:key               config.manage   CONFIG.LABEL_RESET
 *   POST   /admin/config/rollback                   config.manage   CONFIG.ROLLED_BACK
 */
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  type BadgeTemplate,
  BadgeTemplateQuerySchema,
  BadgeTemplateStatusSchema,
  BadgeTemplateUpsertSchema,
  type CheckinFlow,
  type ConfigHistoryItem,
  ConfigRollbackSchema,
  CreateCheckinFlowSchema,
  CreateLookupItemSchema,
  CreateLookupListSchema,
  FlowStatusSchema,
  type FlowVersionItem,
  type FormAdmin,
  type FormVersionItem,
  LabelKeySchema,
  LabelListQuerySchema,
  type LabelOverride,
  LocaleSchema,
  type LookupList,
  type PrintBadgeTemplate,
  ResolveFlowQuerySchema,
  type ResolvedCheckinFlow,
  SaveFlowDraftSchema,
  SaveFormDraftSchema,
  SetLabelSchema,
  UpdateLookupItemSchema,
  UpdateLookupListSchema,
} from '@entrygate/shared';
import { RequireAnyPermission, RequirePermission } from '../../common/auth/auth.decorators.js';
import { UuidParam } from '../../common/validation/uuid-param.js';
import { ZodValidationPipe, createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { BadgeTemplatesService } from './badge-templates.service.js';
import { CheckinFlowsService } from './checkin-flows.service.js';
import { FormsAdminService } from './forms-admin.service.js';
import { LabelsService } from './labels.service.js';
import { LookupsService } from './lookups.service.js';
import { RollbackService } from './rollback.service.js';

class SaveFormDraftDto extends createZodDto(SaveFormDraftSchema) {}
class CreateFlowDto extends createZodDto(CreateCheckinFlowSchema) {}
class SaveFlowDraftDto extends createZodDto(SaveFlowDraftSchema) {}
class FlowStatusDto extends createZodDto(FlowStatusSchema) {}
class ResolveFlowQueryDto extends createZodDto(ResolveFlowQuerySchema) {}
class BadgeUpsertDto extends createZodDto(BadgeTemplateUpsertSchema) {}
class BadgeStatusDto extends createZodDto(BadgeTemplateStatusSchema) {}
class BadgeQueryDto extends createZodDto(BadgeTemplateQuerySchema) {}
class CreateListDto extends createZodDto(CreateLookupListSchema) {}
class UpdateListDto extends createZodDto(UpdateLookupListSchema) {}
class CreateItemDto extends createZodDto(CreateLookupItemSchema) {}
class UpdateItemDto extends createZodDto(UpdateLookupItemSchema) {}
class LabelQueryDto extends createZodDto(LabelListQuerySchema) {}
class SetLabelDto extends createZodDto(SetLabelSchema) {}
class RollbackDto extends createZodDto(ConfigRollbackSchema) {}

const LOCALE_PIPE = new ZodValidationPipe(LocaleSchema);
const LABEL_KEY_PIPE = new ZodValidationPipe(LabelKeySchema);

/** Forms Draft → Publish. */
@Controller('admin/forms')
@RequirePermission('config.manage')
export class FormsAdminController {
  /** @param forms - Service. */
  constructor(private readonly forms: FormsAdminService) {}

  /** @returns Published version + draft. */
  @Get(':visitorTypeId')
  get(@Param('visitorTypeId', UuidParam) id: string): Promise<FormAdmin> {
    return this.forms.get(id);
  }

  /** @returns The form after saving the draft. */
  @Put(':visitorTypeId/draft')
  saveDraft(@Param('visitorTypeId', UuidParam) id: string, @Body() body: SaveFormDraftDto): Promise<FormAdmin> {
    return this.forms.saveDraft(id, body.definition);
  }

  /** @returns The form without draft. */
  @Delete(':visitorTypeId/draft')
  discardDraft(@Param('visitorTypeId', UuidParam) id: string): Promise<FormAdmin> {
    return this.forms.discardDraft(id);
  }

  /** @returns The form with its new published version. */
  @Post(':visitorTypeId/publish')
  @HttpCode(200)
  publish(@Param('visitorTypeId', UuidParam) id: string): Promise<FormAdmin> {
    return this.forms.publish(id);
  }

  /** @returns Every version, newest first. */
  @Get(':visitorTypeId/versions')
  async versions(@Param('visitorTypeId', UuidParam) id: string): Promise<{ items: FormVersionItem[] }> {
    return { items: await this.forms.versions(id) };
  }
}

/** Check-in flow administration. */
@Controller('admin/checkin-flows')
@RequirePermission('config.manage')
export class CheckinFlowsAdminController {
  /** @param flows - Service. */
  constructor(private readonly flows: CheckinFlowsService) {}

  /** @returns All flows. */
  @Get()
  async list(): Promise<{ items: CheckinFlow[] }> {
    return { items: await this.flows.list() };
  }

  /** @returns The new flow (published v1, active). */
  @Post()
  create(@Body() body: CreateFlowDto): Promise<CheckinFlow> {
    return this.flows.create(body);
  }

  /** @returns The flow with its draft. */
  @Put(':id/draft')
  saveDraft(@Param('id', UuidParam) id: string, @Body() body: SaveFlowDraftDto): Promise<CheckinFlow> {
    return this.flows.saveDraft(id, body);
  }

  /** @returns The flow without draft. */
  @Delete(':id/draft')
  discardDraft(@Param('id', UuidParam) id: string): Promise<CheckinFlow> {
    return this.flows.discardDraft(id);
  }

  /** @returns The flow at version + 1. */
  @Post(':id/publish')
  @HttpCode(200)
  publish(@Param('id', UuidParam) id: string): Promise<CheckinFlow> {
    return this.flows.publish(id);
  }

  /** @returns The flow after (de)activation. */
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: FlowStatusDto): Promise<CheckinFlow> {
    return this.flows.setStatus(id, body.isActive);
  }

  /** @returns Published versions, newest first. */
  @Get(':id/versions')
  async versions(@Param('id', UuidParam) id: string): Promise<{ items: FlowVersionItem[] }> {
    return { items: await this.flows.versions(id) };
  }
}

/** The flow a guard device runs. */
@Controller('checkin-flow')
@RequirePermission('visit.checkin')
export class CheckinFlowController {
  /** @param flows - Service. */
  constructor(private readonly flows: CheckinFlowsService) {}

  /** @returns The most specific active flow for the device, or the built-in default. */
  @Get()
  resolve(@Query() query: ResolveFlowQueryDto): Promise<ResolvedCheckinFlow> {
    return this.flows.resolveForRequest(query.visitorTypeId ?? null);
  }
}

/** Badge template administration. */
@Controller('admin/badge-templates')
@RequirePermission('config.manage')
export class BadgeTemplatesAdminController {
  /** @param badges - Service. */
  constructor(private readonly badges: BadgeTemplatesService) {}

  /** @returns All templates. */
  @Get()
  async list(): Promise<{ items: BadgeTemplate[] }> {
    return { items: await this.badges.list() };
  }

  /** @returns The new template. */
  @Post()
  create(@Body() body: BadgeUpsertDto): Promise<BadgeTemplate> {
    return this.badges.create(body);
  }

  /** @returns The saved template. */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: BadgeUpsertDto): Promise<BadgeTemplate> {
    return this.badges.update(id, body);
  }

  /** @returns The new default. */
  @Post(':id/default')
  @HttpCode(200)
  makeDefault(@Param('id', UuidParam) id: string): Promise<BadgeTemplate> {
    return this.badges.makeDefault(id);
  }

  /** @returns The template after (de)activation. */
  @Post(':id/status')
  @HttpCode(200)
  setStatus(@Param('id', UuidParam) id: string, @Body() body: BadgeStatusDto): Promise<BadgeTemplate> {
    return this.badges.setStatus(id, body.isActive);
  }
}

/** The template to print at the gate (and to reprint from the visit view). */
@Controller('badge-template')
@RequireAnyPermission('visit.checkin', 'visit.view')
export class BadgeTemplateController {
  /** @param badges - Service. */
  constructor(private readonly badges: BadgeTemplatesService) {}

  /** @returns Type template → tenant default → built-in. */
  @Get()
  get(@Query() query: BadgeQueryDto): Promise<PrintBadgeTemplate> {
    return this.badges.forPrinting(query.visitorTypeId ?? null);
  }
}

/** Lookup list administration. */
@Controller('admin/lookups')
@RequirePermission('config.manage')
export class LookupsAdminController {
  /** @param lookups - Service. */
  constructor(private readonly lookups: LookupsService) {}

  /** @returns Lists with counts. */
  @Get()
  async list(): Promise<{ items: LookupList[] }> {
    return { items: await this.lookups.list() };
  }

  /** @returns One list with items. */
  @Get(':id')
  get(@Param('id', UuidParam) id: string): Promise<LookupList> {
    return this.lookups.get(id);
  }

  /** @returns The new list. */
  @Post()
  create(@Body() body: CreateListDto): Promise<LookupList> {
    return this.lookups.createList(body);
  }

  /** @returns The updated list. */
  @Put(':id')
  update(@Param('id', UuidParam) id: string, @Body() body: UpdateListDto): Promise<LookupList> {
    return this.lookups.updateList(id, body);
  }

  /** @returns The list with the new item. */
  @Post(':id/items')
  createItem(@Param('id', UuidParam) id: string, @Body() body: CreateItemDto): Promise<LookupList> {
    return this.lookups.createItem(id, body);
  }

  /** @returns The list after the item update. */
  @Put(':id/items/:itemId')
  updateItem(
    @Param('id', UuidParam) id: string,
    @Param('itemId', UuidParam) itemId: string,
    @Body() body: UpdateItemDto,
  ): Promise<LookupList> {
    return this.lookups.updateItem(id, itemId, body);
  }
}

/** Label override administration. */
@Controller('admin/labels')
@RequirePermission('config.manage')
export class LabelsAdminController {
  /** @param labels - Service. */
  constructor(private readonly labels: LabelsService) {}

  /** @returns Overrides (one locale or all). */
  @Get()
  async list(@Query() query: LabelQueryDto): Promise<{ items: LabelOverride[] }> {
    return { items: await this.labels.list(query.locale) };
  }

  /** @returns The stored override. */
  @Put()
  set(@Body() body: SetLabelDto): Promise<LabelOverride> {
    return this.labels.set(body);
  }

  /** Back to the built-in text (204). */
  @Delete(':locale/:key')
  @HttpCode(204)
  async reset(
    @Param('locale', LOCALE_PIPE) locale: string,
    @Param('key', LABEL_KEY_PIPE) key: string,
  ): Promise<void> {
    await this.labels.reset(locale, key);
  }
}

/** Config rollback (restores a history row). */
@Controller('admin/config/rollback')
@RequirePermission('config.manage')
export class RollbackController {
  /** @param rollbacks - Service. */
  constructor(private readonly rollbacks: RollbackService) {}

  /** @returns The new ROLLED_BACK history row. */
  @Post()
  @HttpCode(200)
  rollback(@Body() body: RollbackDto): Promise<{ history: ConfigHistoryItem }> {
    return this.rollbacks.rollback(body);
  }
}
