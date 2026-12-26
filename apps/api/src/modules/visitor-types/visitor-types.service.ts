/**
 * @file visitor-types.service.ts
 * @module visitor-types
 *
 * Visitor types and their versioned forms (DEMO_PLAN §3, SYSTEM_DESIGN §5.2). Admins create and
 * edit types (badge colour, approval, photo, max duration) and publish forms; the gate reads the
 * active types with their published form.
 *
 * Form versions are immutable (DB trigger `form_versions_immutable`): publishing inserts a new
 * version and moves `visitor_types.published_form_version_id`, so old visits keep rendering with
 * the form they were captured with. A new type gets form v1 in the same transaction, because
 * check-in needs a published form for every type (db-engineer decision, wave D1).
 *
 * Every write is audited in its transaction: `CONFIG.VISITOR_TYPE_CREATED/UPDATED` (settings
 * diff) and `CONFIG.FORM_PUBLISHED` (field-level summary from form-diff.ts), runs through
 * ConfigChangeService (config_history row + tenant config version bump + SSE, ADR-032).
 */
import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type FormDefinition, type VisitorType, type VisitorTypeUpsert } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
import { type ConfigChange, ConfigChangeService } from '../config/config-change.service.js';
import { formDiff } from './form-diff.js';

/**
 * Form v1 of a newly created type: no extra fields, a generic DPDP consent text the admin is
 * expected to adjust in the form builder. Not "configurable behaviour" but a starting template.
 */
export const DEFAULT_FORM_DEFINITION: FormDefinition = {
  fields: [],
  consentText:
    'I consent to my name, mobile number, photo and the details above being recorded for site ' +
    'security and visitor management, as required under the Digital Personal Data Protection ' +
    'Act, 2023.',
};

/** Relations loaded with a type to build the contract shape. */
const TYPE_INCLUDE = {
  publishedFormVersion: { select: { id: true, version: true, definition: true } },
} as const;

type TypeRow = Prisma.VisitorTypeGetPayload<{ include: typeof TYPE_INCLUDE }>;

/** The settings columns compared for the audit diff. */
function settingsOf(row: {
  code: string;
  name: string;
  color: string;
  requiresApproval: boolean;
  photoRequired: boolean;
  maxDurationMinutes: number;
  maxStayEnabled: boolean;
  isActive: boolean;
  sortOrder: number;
}): Record<string, unknown> {
  return {
    code: row.code,
    name: row.name,
    color: row.color,
    requiresApproval: row.requiresApproval,
    photoRequired: row.photoRequired,
    maxDurationMinutes: row.maxDurationMinutes,
    maxStayEnabled: row.maxStayEnabled,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
  };
}

/**
 * SHA-256 hex of a consent text; stored on the form version and copied to each visit as proof
 * of what the visitor accepted.
 *
 * @param text - Consent text.
 * @returns Hex digest.
 */
export function consentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Maps a type row to the `VisitorType` contract.
 *
 * @param row - Type with its published form version.
 * @returns The contract shape.
 * @throws Error when the type has no published form (only possible mid-creation).
 */
export function toVisitorType(row: TypeRow): VisitorType {
  const form = row.publishedFormVersion;
  if (!form) throw new Error(`Visitor type ${row.code} has no published form`);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    color: row.color,
    requiresApproval: row.requiresApproval,
    photoRequired: row.photoRequired,
    maxDurationMinutes: row.maxDurationMinutes,
    maxStayEnabled: row.maxStayEnabled,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    form: {
      versionId: form.id,
      version: form.version,
      definition: form.definition as unknown as FormDefinition,
    },
  };
}

function notFound(): AppException {
  return new AppException(
    HttpStatus.NOT_FOUND,
    'VISITOR_TYPE_NOT_FOUND',
    'This visitor type no longer exists.',
  );
}

/** True for a unique-constraint violation (duplicate code). */
function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** Visitor type reads and admin writes. */
@Injectable()
export class VisitorTypesService {
  /**
   * @param db      - Tenant-scoped Prisma client.
   * @param audit   - Audit writer.
   * @param changes - Config write wrapper (config_history + version bump + SSE, ADR-032).
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
    private readonly changes: ConfigChangeService,
  ) {}

  /**
   * @param includeInactive - true for the admin list.
   * @returns Types in display order, with their published form.
   */
  async list(includeInactive: boolean): Promise<VisitorType[]> {
    const rows = await this.db.client.visitorType.findMany({
      where: includeInactive
        ? { publishedFormVersionId: { not: null } }
        : { isActive: true, publishedFormVersionId: { not: null } },
      include: TYPE_INCLUDE,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toVisitorType);
  }

  /**
   * @param id - Type id.
   * @returns The type.
   * @throws AppException 404 VISITOR_TYPE_NOT_FOUND.
   */
  async get(id: string): Promise<VisitorType> {
    const row = await this.db.client.visitorType.findFirst({
      where: { id },
      include: TYPE_INCLUDE,
    });
    if (!row) throw notFound();
    return toVisitorType(row);
  }

  /**
   * Creates a type with form v1 ({@link DEFAULT_FORM_DEFINITION}).
   *
   * @param body - Settings.
   * @returns The new type.
   * @throws AppException 409 VISITOR_TYPE_CODE_TAKEN.
   * @sideeffect Audit `CONFIG.VISITOR_TYPE_CREATED` (+ `CONFIG.FORM_PUBLISHED` for v1);
   *             config_history VisitorType CREATED + Form PUBLISHED; config version bump.
   */
  async create(body: VisitorTypeUpsert): Promise<VisitorType> {
    const tenantId = RequestContext.requireTenantId();
    try {
      const id = await this.changes.apply(async (tx, change) => {
        const id = uuidv7();
        await tx.visitorType.create({ data: { id, tenantId, ...body } });
        await this.audit.record(tx, {
          action: 'CONFIG.VISITOR_TYPE_CREATED',
          entity: 'VisitorType',
          entityId: id,
          entityLabel: `Visitor type ${body.code}`,
          changes: diff(null, settingsOf(body)),
        });
        await change.history({
          entity: 'VisitorType',
          entityId: id,
          version: 1,
          action: 'CREATED',
          before: null,
          after: settingsOf(body),
        });
        await this.publishInTx(tx, change, { id, code: body.code, publishedVersion: null }, DEFAULT_FORM_DEFINITION);
        return id;
      });
      return this.get(id);
    } catch (err) {
      if (isUniqueViolation(err)) throw codeTaken();
      throw err;
    }
  }

  /**
   * Updates a type's settings.
   *
   * @param id   - Type id.
   * @param body - New settings.
   * @returns The updated type.
   * @throws AppException 404 / 409 VISITOR_TYPE_CODE_TAKEN.
   * @sideeffect Audit `CONFIG.VISITOR_TYPE_UPDATED` with the settings diff (none if unchanged);
   *             config_history VisitorType UPDATED; config version bump.
   */
  async update(id: string, body: VisitorTypeUpsert): Promise<VisitorType> {
    try {
      await this.changes.apply(async (tx, change) => {
        const before = await tx.visitorType.findFirst({ where: { id } });
        if (!before) throw notFound();
        const changes = diff(settingsOf(before), settingsOf(body));
        if (changes.length === 0) return;
        await tx.visitorType.update({ where: { id }, data: body });
        await this.audit.record(tx, {
          action: 'CONFIG.VISITOR_TYPE_UPDATED',
          entity: 'VisitorType',
          entityId: id,
          entityLabel: `Visitor type ${body.code}`,
          changes,
        });
        // visitor_types has no version column; history numbers are informational (0 = n/a).
        await change.history({
          entity: 'VisitorType',
          entityId: id,
          version: 0,
          action: 'UPDATED',
          before: settingsOf(before),
          after: settingsOf(body),
        });
        change.bump();
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw codeTaken();
      throw err;
    }
    return this.get(id);
  }

  /**
   * Publishes a new form version for a type (never edits the current one).
   *
   * @param id         - Type id.
   * @param definition - Validated form definition.
   * @returns The type with its new form.
   * @throws AppException 404; 409 FORM_UNCHANGED when identical to the published form.
   * @sideeffect Audit `CONFIG.FORM_PUBLISHED` with a field-level summary; history Form PUBLISHED.
   */
  async publishForm(id: string, definition: FormDefinition): Promise<VisitorType> {
    await this.changes.apply(async (tx, change) => {
      const type = await tx.visitorType.findFirst({ where: { id }, include: TYPE_INCLUDE });
      if (!type) throw notFound();
      await this.publishInTx(
        tx,
        change,
        { id, code: type.code, publishedVersion: type.publishedFormVersion },
        definition,
      );
    });
    return this.get(id);
  }

  /**
   * Inserts the next immutable form version inside a config change and points the type at it.
   * Shared by the direct publish above and Config Studio's draft → publish.
   *
   * @param tx         - Transaction of the change.
   * @param change     - Config change (history + bump).
   * @param type       - The type and its current published version (null while creating).
   * @param definition - Validated definition.
   * @returns The new version's id and number.
   * @throws AppException 409 FORM_UNCHANGED when identical to the published form.
   * @sideeffect form_versions insert, visitor_types pointer, audit CONFIG.FORM_PUBLISHED,
   *             history Form PUBLISHED, bump.
   */
  async publishInTx(
    tx: TenantTx,
    change: ConfigChange,
    type: {
      id: string;
      code: string;
      publishedVersion: { version: number; definition: unknown } | null;
    },
    definition: FormDefinition,
  ): Promise<{ versionId: string; version: number; formId: string }> {
    const userId = RequestContext.get().principal?.userId ?? null;
    const before = (type.publishedVersion?.definition ?? null) as FormDefinition | null;
    const changes = formDiff(before, definition);
    if (before !== null && changes.length === 0) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'FORM_UNCHANGED',
        'The form is the same as the published version. Make a change before publishing.',
      );
    }
    const last = await tx.formVersion.findFirst({
      where: { visitorTypeId: type.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (last?.version ?? 0) + 1;
    const versionId = uuidv7();
    const created = await tx.formVersion.create({
      data: {
        id: versionId,
        tenantId: change.tenantId,
        visitorTypeId: type.id,
        version,
        definition: definition as unknown as Prisma.InputJsonValue,
        consentTextHash: consentHash(definition.consentText),
        createdBy: userId,
      },
      select: { formId: true },
    });
    await tx.visitorType.update({ where: { id: type.id }, data: { publishedFormVersionId: versionId } });
    // The BEFORE INSERT trigger fills form_id (creating the forms row when needed).
    const formId =
      created.formId ??
      (await tx.form.findFirst({ where: { visitorTypeId: type.id }, select: { id: true } }))?.id;
    if (!formId) throw new Error('form_versions trigger did not set form_id');
    await this.audit.record(tx, {
      action: 'CONFIG.FORM_PUBLISHED',
      entity: 'VisitorType',
      entityId: type.id,
      entityLabel: `Visitor type ${type.code} form v${version}`,
      changes,
      meta: { version, formVersionId: versionId, previousVersion: type.publishedVersion?.version ?? null },
    });
    await change.history({
      entity: 'Form',
      entityId: formId,
      version,
      action: 'PUBLISHED',
      before: before === null ? null : { definition: before },
      after: { definition, formVersionId: versionId },
    });
    change.bump();
    return { versionId, version, formId };
  }
}

function codeTaken(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    'VISITOR_TYPE_CODE_TAKEN',
    'Another visitor type already uses this code.',
  );
}
