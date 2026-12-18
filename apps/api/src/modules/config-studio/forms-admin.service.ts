/**
 * @file forms-admin.service.ts
 * @module config-studio
 *
 * Forms Draft → Publish (SYSTEM_DESIGN §5.9, ROADMAP Step 3, ADR-032). Each visitor type has one
 * `forms` row holding an optional draft; published versions are the immutable `form_versions`
 * rows the gate renders. Saving a draft never changes check-in; publishing inserts the next
 * version (VisitorTypesService.publishInTx, the same code as the direct publish route), clears
 * the draft and bumps the config version.
 *
 * Audit (same transaction): CONFIG.FORM_DRAFT_SAVED / FORM_DRAFT_DISCARDED / FORM_PUBLISHED.
 * History: entity Form, DRAFT_SAVED (after = the draft, or null when discarded) and PUBLISHED.
 */
import { Injectable } from '@nestjs/common';
import {
  type FormAdmin,
  type FormDefinition,
  FormDefinitionSchema,
  FlowErrorCode,
  type FormVersionItem,
} from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { ValidationFailedException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { toValidationIssues } from '../../common/validation/zod-validation.pipe.js';
import { AuditService } from '../audit/audit.service.js';
import { ConfigChangeService } from '../config/config-change.service.js';
import { formDiff } from '../visitor-types/form-diff.js';
import { VisitorTypesService } from '../visitor-types/visitor-types.service.js';
import { conflict, notFound, sameJson } from './studio-common.js';

const FORM_INCLUDE = {
  draftUpdatedByUser: { select: { name: true } },
  visitorType: {
    select: {
      id: true,
      code: true,
      publishedFormVersion: { select: { id: true, version: true, definition: true, createdAt: true } },
    },
  },
} as const;

function typeNotFound() {
  return notFound(FlowErrorCode.VISITOR_TYPE_NOT_FOUND, 'This visitor type no longer exists.');
}

function noDraft() {
  return conflict(FlowErrorCode.FORM_NO_DRAFT, 'There is no draft of this form.');
}

/** Form drafts, publishing and version history. */
@Injectable()
export class FormsAdminService {
  /**
   * @param db      - Tenant-scoped client.
   * @param audit   - Audit writer.
   * @param changes - Config change wrapper.
   * @param types   - Publishes versions.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
    private readonly types: VisitorTypesService,
  ) {}

  /**
   * @param visitorTypeId - Type.
   * @returns The published version and the draft.
   * @throws 404 VISITOR_TYPE_NOT_FOUND.
   */
  async get(visitorTypeId: string): Promise<FormAdmin> {
    const form = await this.db.client.form.findFirst({
      where: { visitorTypeId },
      include: FORM_INCLUDE,
    });
    const published = form?.visitorType.publishedFormVersion;
    if (!form || !published) throw typeNotFound();
    return {
      visitorTypeId,
      formId: form.id,
      name: form.name,
      published: {
        versionId: published.id,
        version: published.version,
        definition: published.definition as unknown as FormDefinition,
        publishedAt: published.createdAt.toISOString(),
      },
      draft:
        form.draftDefinition && form.draftUpdatedAt
          ? {
              definition: form.draftDefinition as unknown as FormDefinition,
              updatedAt: form.draftUpdatedAt.toISOString(),
              updatedByName: form.draftUpdatedByUser?.name ?? null,
            }
          : null,
    };
  }

  /**
   * Saves (replaces) the draft.
   *
   * @param visitorTypeId - Type.
   * @param definition    - Validated definition.
   * @returns The form.
   * @throws 404; 409 FORM_UNCHANGED when equal to the current draft (or, without a draft, to
   *         the published version).
   * @sideeffect Audit CONFIG.FORM_DRAFT_SAVED; history Form DRAFT_SAVED. No version bump.
   */
  async saveDraft(visitorTypeId: string, definition: FormDefinition): Promise<FormAdmin> {
    const userId = RequestContext.get().principal?.userId ?? null;
    await this.changes.apply(async (tx, change) => {
      const form = await tx.form.findFirst({ where: { visitorTypeId }, include: FORM_INCLUDE });
      const published = form?.visitorType.publishedFormVersion;
      if (!form || !published) throw typeNotFound();
      const base = (form.draftDefinition ?? published.definition) as unknown as FormDefinition;
      if (sameJson(base, definition)) {
        throw conflict(FlowErrorCode.FORM_UNCHANGED, 'The draft already has these changes.');
      }
      await tx.form.update({
        where: { id: form.id },
        data: {
          draftDefinition: definition as unknown as Prisma.InputJsonValue,
          draftUpdatedBy: userId,
          draftUpdatedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.FORM_DRAFT_SAVED',
        entity: 'VisitorType',
        entityId: visitorTypeId,
        entityLabel: `Visitor type ${form.visitorType.code} form draft`,
        changes: formDiff(base, definition),
        meta: { formId: form.id, publishedVersion: published.version },
      });
      await change.history({
        entity: 'Form',
        entityId: form.id,
        version: published.version,
        action: 'DRAFT_SAVED',
        before: form.draftDefinition ? { draft: form.draftDefinition } : null,
        after: { draft: definition },
      });
    });
    return this.get(visitorTypeId);
  }

  /**
   * Discards the draft.
   *
   * @param visitorTypeId - Type.
   * @returns The form.
   * @throws 404; 409 FORM_NO_DRAFT.
   * @sideeffect Audit CONFIG.FORM_DRAFT_DISCARDED; history Form DRAFT_SAVED with after = null.
   */
  async discardDraft(visitorTypeId: string): Promise<FormAdmin> {
    await this.changes.apply(async (tx, change) => {
      const form = await tx.form.findFirst({ where: { visitorTypeId }, include: FORM_INCLUDE });
      const published = form?.visitorType.publishedFormVersion;
      if (!form || !published) throw typeNotFound();
      if (!form.draftDefinition) throw noDraft();
      await tx.form.update({
        where: { id: form.id },
        data: { draftDefinition: Prisma.DbNull, draftUpdatedBy: null, draftUpdatedAt: null },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.FORM_DRAFT_DISCARDED',
        entity: 'VisitorType',
        entityId: visitorTypeId,
        entityLabel: `Visitor type ${form.visitorType.code} form draft`,
        changes: [],
        meta: { formId: form.id, publishedVersion: published.version },
      });
      await change.history({
        entity: 'Form',
        entityId: form.id,
        version: published.version,
        action: 'DRAFT_SAVED',
        before: { draft: form.draftDefinition },
        after: null,
        reason: 'Draft discarded',
      });
    });
    return this.get(visitorTypeId);
  }

  /**
   * Publishes the draft as the next immutable version and clears it.
   *
   * @param visitorTypeId - Type.
   * @returns The form (draft null, new published version).
   * @throws 404; 409 FORM_NO_DRAFT / FORM_UNCHANGED; 400 when the stored draft no longer
   *         validates (rules changed since it was saved).
   * @sideeffect Audit CONFIG.FORM_PUBLISHED; history Form PUBLISHED; config version bump; SSE.
   */
  async publish(visitorTypeId: string): Promise<FormAdmin> {
    await this.changes.apply(async (tx, change) => {
      const form = await tx.form.findFirst({ where: { visitorTypeId }, include: FORM_INCLUDE });
      const published = form?.visitorType.publishedFormVersion;
      if (!form || !published) throw typeNotFound();
      if (!form.draftDefinition) throw noDraft();
      // Re-validate: the draft was valid when saved, but publishing is the last gate.
      const parsed = FormDefinitionSchema.safeParse(form.draftDefinition);
      if (!parsed.success) throw new ValidationFailedException(toValidationIssues(parsed.error.issues));
      const definition = parsed.data;
      await this.types.publishInTx(
        tx,
        change,
        { id: visitorTypeId, code: form.visitorType.code, publishedVersion: published },
        definition,
      );
      await tx.form.update({
        where: { id: form.id },
        data: { draftDefinition: Prisma.DbNull, draftUpdatedBy: null, draftUpdatedAt: null },
      });
    });
    return this.get(visitorTypeId);
  }

  /**
   * @param visitorTypeId - Type.
   * @returns Every version, newest first.
   * @throws 404.
   */
  async versions(visitorTypeId: string): Promise<FormVersionItem[]> {
    const type = await this.db.client.visitorType.findFirst({
      where: { id: visitorTypeId },
      select: { publishedFormVersionId: true },
    });
    if (!type) throw typeNotFound();
    const rows = await this.db.client.formVersion.findMany({
      where: { visitorTypeId },
      orderBy: { version: 'desc' },
      include: { createdByUser: { select: { name: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      definition: r.definition as unknown as FormDefinition,
      createdAt: r.createdAt.toISOString(),
      createdByName: r.createdByUser?.name ?? null,
      isPublished: r.id === type.publishedFormVersionId,
    }));
  }
}
