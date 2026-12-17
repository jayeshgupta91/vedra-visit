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
 * diff) and `CONFIG.FORM_PUBLISHED` (field-level summary from form-diff.ts).
 */
import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type FormDefinition, type VisitorType, type VisitorTypeUpsert } from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';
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
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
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
   * @sideeffect Audit `CONFIG.VISITOR_TYPE_CREATED` (+ `CONFIG.FORM_PUBLISHED` for v1).
   */
  async create(body: VisitorTypeUpsert): Promise<VisitorType> {
    const tenantId = RequestContext.requireTenantId();
    const userId = RequestContext.get().principal?.userId ?? null;
    try {
      const id = await this.db.client.$transaction(async (tx) => {
        const id = uuidv7();
        await tx.visitorType.create({ data: { id, tenantId, ...body } });
        const versionId = uuidv7();
        await tx.formVersion.create({
          data: {
            id: versionId,
            tenantId,
            visitorTypeId: id,
            version: 1,
            definition: DEFAULT_FORM_DEFINITION as unknown as Prisma.InputJsonValue,
            consentTextHash: consentHash(DEFAULT_FORM_DEFINITION.consentText),
            createdBy: userId,
          },
        });
        await tx.visitorType.update({ where: { id }, data: { publishedFormVersionId: versionId } });
        await this.audit.record(tx, {
          action: 'CONFIG.VISITOR_TYPE_CREATED',
          entity: 'VisitorType',
          entityId: id,
          entityLabel: `Visitor type ${body.code}`,
          changes: diff(null, settingsOf(body)),
        });
        await this.audit.record(tx, {
          action: 'CONFIG.FORM_PUBLISHED',
          entity: 'VisitorType',
          entityId: id,
          entityLabel: `Visitor type ${body.code} form v1`,
          changes: formDiff(null, DEFAULT_FORM_DEFINITION),
          meta: { version: 1, formVersionId: versionId },
        });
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
   * @sideeffect Audit `CONFIG.VISITOR_TYPE_UPDATED` with the settings diff (none if unchanged).
   */
  async update(id: string, body: VisitorTypeUpsert): Promise<VisitorType> {
    try {
      await this.db.client.$transaction(async (tx) => {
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
   * @sideeffect Audit `CONFIG.FORM_PUBLISHED` with a field-level summary.
   */
  async publishForm(id: string, definition: FormDefinition): Promise<VisitorType> {
    const tenantId = RequestContext.requireTenantId();
    const userId = RequestContext.get().principal?.userId ?? null;
    await this.db.client.$transaction(async (tx) => {
      const type = await tx.visitorType.findFirst({ where: { id }, include: TYPE_INCLUDE });
      if (!type) throw notFound();
      const before = (type.publishedFormVersion?.definition ?? null) as FormDefinition | null;
      const changes = formDiff(before, definition);
      if (changes.length === 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'FORM_UNCHANGED',
          'The form is the same as the published version. Make a change before publishing.',
        );
      }
      const last = await tx.formVersion.findFirst({
        where: { visitorTypeId: id },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const version = (last?.version ?? 0) + 1;
      const versionId = uuidv7();
      await tx.formVersion.create({
        data: {
          id: versionId,
          tenantId,
          visitorTypeId: id,
          version,
          definition: definition as unknown as Prisma.InputJsonValue,
          consentTextHash: consentHash(definition.consentText),
          createdBy: userId,
        },
      });
      await tx.visitorType.update({ where: { id }, data: { publishedFormVersionId: versionId } });
      await this.audit.record(tx, {
        action: 'CONFIG.FORM_PUBLISHED',
        entity: 'VisitorType',
        entityId: id,
        entityLabel: `Visitor type ${type.code} form v${version}`,
        changes,
        meta: {
          version,
          formVersionId: versionId,
          previousVersion: type.publishedFormVersion?.version ?? null,
        },
      });
    });
    return this.get(id);
  }
}

function codeTaken(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    'VISITOR_TYPE_CODE_TAKEN',
    'Another visitor type already uses this code.',
  );
}
