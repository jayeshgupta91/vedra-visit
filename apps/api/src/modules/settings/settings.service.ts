/**
 * @file settings.service.ts
 * @module settings
 *
 * Tenant-level settings stored in `tenants.settings` until Config Core exists (ROADMAP step 2,
 * ADR-024). Today it holds one key: `visitorIdentifier` (what identifies a returning visitor:
 * mobile, email, ID number or a custom code).
 *
 * Reads tolerate a missing or malformed value by falling back to DEFAULT_VISITOR_IDENTIFIER
 * (mobile), so a tenant that never touched the setting keeps the original behaviour. A change
 * bumps `tenants.config_version` (clients compare it with their cached config, §5.9) and is
 * audited `CONFIG.VISITOR_IDENTIFIER_CHANGED` in the same transaction; the diff holds config
 * values only (type, label, help text, pattern, uppercase), never personal data.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type VisitorIdentifierConfig,
  VisitorIdentifierConfigSchema,
} from '@entrygate/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { RequestContext } from '../../common/context/request-context.js';
import { diff } from '../audit/audit-diff.js';
import { AuditService } from '../audit/audit.service.js';

/** The audited fields of the identifier setting, with absent optional values as null. */
function auditView(cfg: VisitorIdentifierConfig): Record<string, unknown> {
  return {
    type: cfg.type,
    label: cfg.label,
    helpText: cfg.helpText ?? null,
    pattern: cfg.pattern ?? null,
    uppercase: cfg.uppercase,
  };
}

/** Reads a settings JSON value as an object. */
function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Tenant settings reads and admin writes. */
@Injectable()
export class SettingsService {
  /**
   * @param db    - Tenant-scoped Prisma client.
   * @param audit - Audit writer.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The current tenant's visitor identifier setting.
   *
   * @returns The stored setting, or DEFAULT_VISITOR_IDENTIFIER when unset or unreadable.
   */
  async visitorIdentifier(): Promise<VisitorIdentifierConfig> {
    const tenantId = RequestContext.requireTenantId();
    const tenant = await this.db.client.tenant.findFirst({
      where: { id: tenantId },
      select: { settings: true },
    });
    const parsed = VisitorIdentifierConfigSchema.safeParse(
      asObject(tenant?.settings).visitorIdentifier,
    );
    return parsed.success ? parsed.data : DEFAULT_VISITOR_IDENTIFIER;
  }

  /**
   * Changes the visitor identifier setting.
   *
   * @param next - Validated setting (VisitorIdentifierConfigSchema output).
   * @returns The stored setting.
   * @throws AppException 409 SETTING_UNCHANGED when nothing differs from the current value.
   * @sideeffect Bumps `tenants.config_version`; audit `CONFIG.VISITOR_IDENTIFIER_CHANGED`.
   */
  async updateVisitorIdentifier(next: VisitorIdentifierConfig): Promise<VisitorIdentifierConfig> {
    const tenantId = RequestContext.requireTenantId();
    // Drop empty optional values so "no pattern" is stored as absent, not "".
    const clean: VisitorIdentifierConfig = {
      type: next.type,
      label: next.label,
      uppercase: next.uppercase,
      ...(next.helpText ? { helpText: next.helpText } : {}),
      ...(next.pattern ? { pattern: next.pattern } : {}),
    };
    await this.db.client.$transaction(async (tx) => {
      const tenant = await tx.tenant.findFirst({
        where: { id: tenantId },
        select: { settings: true },
      });
      const settings = asObject(tenant?.settings);
      const stored = VisitorIdentifierConfigSchema.safeParse(settings.visitorIdentifier);
      const before = stored.success ? stored.data : DEFAULT_VISITOR_IDENTIFIER;
      const changes = diff(auditView(before), auditView(clean));
      if (changes.length === 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'SETTING_UNCHANGED',
          'The visitor identifier is already set this way.',
        );
      }
      await tx.tenant.update({
        where: { id: tenantId },
        data: {
          settings: { ...settings, visitorIdentifier: clean },
          configVersion: { increment: 1 },
        },
      });
      await this.audit.record(tx, {
        action: 'CONFIG.VISITOR_IDENTIFIER_CHANGED',
        entity: 'Tenant',
        entityId: tenantId,
        entityLabel: 'Setting visitorIdentifier',
        changes,
      });
    });
    return clean;
  }
}
