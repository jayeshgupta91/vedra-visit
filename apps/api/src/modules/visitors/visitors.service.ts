/**
 * @file visitors.service.ts
 * @module visitors
 *
 * Repeat-visitor lookup, the configurable visitor identifier and the watchlist check
 * (DEMO_PLAN §3, ADR-024, `GET /visitors/lookup`). The visit check-in (VisitsService) uses
 * {@link VisitorsService.resolveIdentifier} and {@link VisitorsService.watchlistMatch} too.
 *
 * Identifier: the tenant setting (SettingsService) says what identifies a visitor (MOBILE by
 * default, or EMAIL / ID_NUMBER / CUSTOM). What the guard typed is normalised with the shared
 * `normalizeVisitorIdentifier` and matched on `visitors (identifier_type, identifier_value)`.
 * For ID_NUMBER the stored value is the HMAC of the number (same scheme as
 * `visits.id_number_hash`) and only the masked last 4 is displayed: the full number is never
 * stored. Visitors created under an older identifier type are not matched under a new one.
 *
 * The lookup returns the visitor's name and last answers so the guard needn't retype them;
 * `profile` never holds sensitive (ID number) fields.
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type VisitorIdentifierConfig,
  type VisitorIdentifierType,
  type VisitorLookupResponse,
  maskVisitorIdentifier,
  normalizeVisitorIdentifier,
} from '@entrygate/shared';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { hashIdNumber } from '../../common/privacy/pii.js';
import { SettingsService } from '../settings/settings.service.js';

/** The strongest active watchlist entry matching a visitor. */
export interface WatchlistHit {
  id: string;
  action: 'ALERT' | 'BLOCK';
}

/** A typed identifier after normalisation, ready for matching and storage. */
export interface ResolvedIdentifier {
  /** The setting it was resolved with. */
  config: VisitorIdentifierConfig;
  type: VisitorIdentifierType;
  /** Stored/matched value (`visitors.identifier_value`): the HMAC for ID_NUMBER. */
  value: string;
  /** Safe to show (`visitors.identifier_display`): masked for ID_NUMBER. */
  display: string;
  /** For MOBILE: the normalised mobile. */
  mobile: string | null;
  /** For ID_NUMBER: the HMAC, also used for watchlist matching. */
  idNumberHash: string | null;
}

/** Visitor lookups and identifier handling. */
@Injectable()
export class VisitorsService {
  /**
   * @param db       - Tenant-scoped Prisma client.
   * @param settings - The tenant's identifier setting.
   * @param env      - ID_HASH_KEY.
   */
  constructor(
    private readonly db: TenantPrismaService,
    private readonly settings: SettingsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * Normalises a typed identifier with the tenant's current setting.
   *
   * @param raw - What the guard typed.
   * @returns Type, stored value and display form.
   * @throws AppException 400 IDENTIFIER_INVALID with the user-facing message.
   */
  async resolveIdentifier(raw: string): Promise<ResolvedIdentifier> {
    return this.resolveWith(await this.settings.visitorIdentifier(), raw);
  }

  /**
   * The identifier of a check-in (`POST /visits`): the contact `mobile` when the tenant
   * identifies visitors by mobile, otherwise the separate `identifier` field.
   *
   * @param mobile     - Contact mobile of the request.
   * @param identifier - The configured identifier as typed (required unless MOBILE).
   * @returns The resolved identifier.
   * @throws AppException 400 IDENTIFIER_REQUIRED / IDENTIFIER_INVALID.
   */
  async resolveForCheckIn(mobile: string, identifier?: string): Promise<ResolvedIdentifier> {
    const config = await this.settings.visitorIdentifier();
    if (config.type === 'MOBILE') return this.resolveWith(config, mobile);
    if (!identifier) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDENTIFIER_REQUIRED',
        `${config.label} is required`,
      );
    }
    return this.resolveWith(config, identifier);
  }

  private resolveWith(config: VisitorIdentifierConfig, raw: string): ResolvedIdentifier {
    const normalized = normalizeVisitorIdentifier(config, raw);
    if (!normalized.ok) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'IDENTIFIER_INVALID', normalized.message);
    }
    if (config.type === 'ID_NUMBER') {
      const hash = hashIdNumber(this.env.ID_HASH_KEY, normalized.value);
      return {
        config,
        type: config.type,
        value: hash,
        display: maskVisitorIdentifier('ID_NUMBER', normalized.value),
        mobile: null,
        idNumberHash: hash,
      };
    }
    return {
      config,
      type: config.type,
      value: normalized.value,
      display: normalized.value,
      mobile: config.type === 'MOBILE' ? normalized.value : null,
      idNumberHash: null,
    };
  }

  /**
   * Finds active watchlist entries for a mobile and/or ID hash; BLOCK wins over ALERT.
   *
   * @param mobile         - Visitor mobile, when known.
   * @param idNumberHashes - HMACs of ID numbers captured (identifier and/or form field).
   * @returns The strongest hit, or null.
   */
  async watchlistMatch(
    mobile: string | null,
    ...idNumberHashes: Array<string | null>
  ): Promise<WatchlistHit | null> {
    const hashes = [...new Set(idNumberHashes.filter((h): h is string => !!h))];
    const or = [
      ...(mobile ? [{ mobile }] : []),
      ...(hashes.length ? [{ idNumberHash: { in: hashes } }] : []),
    ];
    if (or.length === 0) return null;
    const rows = await this.db.client.watchlistEntry.findMany({
      where: { isActive: true, OR: or },
      select: { id: true, action: true },
    });
    const block = rows.find((r) => r.action === 'BLOCK');
    const hit = block ?? rows[0];
    return hit ? { id: hit.id, action: hit.action === 'BLOCK' ? 'BLOCK' : 'ALERT' } : null;
  }

  /**
   * `GET /visitors/lookup?identifier=` (alias `?mobile=`).
   *
   * @param raw - The identifier as typed.
   * @returns The visitor (or null) and the watchlist status.
   * @throws AppException 400 IDENTIFIER_INVALID.
   */
  async lookup(raw: string): Promise<VisitorLookupResponse> {
    const id = await this.resolveIdentifier(raw);
    const visitor = await this.db.client.visitor.findFirst({
      where: { identifierType: id.type, identifierValue: id.value },
      include: { lastHost: { select: { id: true, name: true } } },
    });
    // MOBILE / ID_NUMBER match the typed value; other kinds (and a found visitor in general)
    // are also checked on the visitor's stored contact mobile.
    const hit = await this.watchlistMatch(id.mobile ?? visitor?.mobile ?? null, id.idNumberHash);
    return {
      visitor: visitor
        ? {
            id: visitor.id,
            mobile: visitor.mobile,
            fullName: visitor.fullName,
            photoFileId: visitor.photoFileId,
            visitCount: visitor.visitCount,
            lastVisitAt: visitor.lastVisitAt?.toISOString() ?? null,
            lastCustomData: (visitor.profile ?? {}) as Record<string, Record<string, unknown>>,
            lastVisitorTypeId: visitor.lastVisitorTypeId,
            lastHost: visitor.lastHost,
            identifier: {
              type: visitor.identifierType as VisitorIdentifierType,
              display: visitor.identifierDisplay,
            },
          }
        : null,
      watchlist: hit?.action ?? 'NONE',
    };
  }
}
