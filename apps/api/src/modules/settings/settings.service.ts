/**
 * @file settings.service.ts
 * @module settings
 *
 * The visitor identifier setting (what identifies a returning visitor: mobile, email, ID number
 * or a custom code; ADR-024). Since ADR-032 it is the Config Core registry key
 * `visitor.identifier` (TENANT scope); these routes are kept for the guard app and the existing
 * settings screen and delegate to ConfigService.
 *
 * Reads fall back to DEFAULT_VISITOR_IDENTIFIER (mobile), and to the legacy
 * `tenants.settings.visitorIdentifier` copy until it is saved again (ConfigCache). A change goes
 * through ConfigService.set: config_history, version bump, SSE, and the audit record
 * `CONFIG.VISITOR_IDENTIFIER_CHANGED` in the same transaction; the diff holds config values only
 * (type, label, help text, pattern, uppercase), never personal data.
 */
import { HttpStatus, Injectable } from '@nestjs/common';
import { type VisitorIdentifierConfig } from '@entrygate/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { diff } from '../audit/audit-diff.js';
import { ConfigService } from '../config/config.service.js';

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

/** Tenant settings reads and admin writes. */
@Injectable()
export class SettingsService {
  /** @param config - Config Core (registry key `visitor.identifier`). */
  constructor(private readonly config: ConfigService) {}

  /**
   * The current tenant's visitor identifier setting.
   *
   * @returns The effective setting (TENANT override, legacy tenants.settings value, or the
   *          registry default DEFAULT_VISITOR_IDENTIFIER).
   */
  async visitorIdentifier(): Promise<VisitorIdentifierConfig> {
    return this.config.resolve('visitor.identifier', {});
  }

  /**
   * Changes the visitor identifier setting.
   *
   * @param next - Validated setting (VisitorIdentifierConfigSchema output).
   * @returns The stored setting.
   * @throws AppException 409 SETTING_UNCHANGED when nothing differs from the current value.
   * @sideeffect TENANT override of `visitor.identifier` (legacy copy removed), config_history,
   *             config version bump + SSE; audit `CONFIG.VISITOR_IDENTIFIER_CHANGED`.
   */
  async updateVisitorIdentifier(next: VisitorIdentifierConfig): Promise<VisitorIdentifierConfig> {
    // Drop empty optional values so "no pattern" is stored as absent, not "".
    const clean: VisitorIdentifierConfig = {
      type: next.type,
      label: next.label,
      uppercase: next.uppercase,
      ...(next.helpText ? { helpText: next.helpText } : {}),
      ...(next.pattern ? { pattern: next.pattern } : {}),
    };
    const before = await this.visitorIdentifier();
    const changes = diff(auditView(before), auditView(clean));
    if (changes.length === 0) {
      throw new AppException(
        HttpStatus.CONFLICT,
        'SETTING_UNCHANGED',
        'The visitor identifier is already set this way.',
      );
    }
    // The route predates Config Core: keep its audit action and field-level diff.
    await this.config.set(
      'visitor.identifier',
      { scopeType: 'TENANT', value: clean },
      { auditAction: 'CONFIG.VISITOR_IDENTIFIER_CHANGED', auditChanges: changes },
    );
    return clean;
  }
}
