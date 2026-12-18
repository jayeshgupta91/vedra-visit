/**
 * @file pwa.service.ts
 * @module pwa
 *
 * Resolves a tenant's branding for the public manifest route. The tenant is found by its
 * public slug BEFORE any tenant context exists, so the lookup uses the unscoped PrismaService
 * deliberately (one row by slug, id and status only); settings are then read through
 * ConfigService with that tenant id, like every other config read.
 */
import { Injectable } from '@nestjs/common';
import { getConfigDefinition, type PwaManifest } from '@entrygate/shared';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { ConfigService } from '../config/config.service.js';
import { buildManifest } from './pwa-manifest.js';

/** Per-tenant manifest. */
@Injectable()
export class PwaService {
  /**
   * @param prisma - Unscoped client: tenant lookup by public slug only.
   * @param config - Branding settings.
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * @param slug - Tenant slug, or null.
   * @returns The tenant's manifest, or the product default for null / unknown / suspended.
   */
  async manifest(slug: string | null): Promise<PwaManifest> {
    const tenant = slug
      ? await this.prisma.tenant.findFirst({ where: { slug, status: 'ACTIVE' }, select: { id: true, slug: true } })
      : null;
    if (!tenant) {
      return buildManifest({
        appName: getConfigDefinition('branding.appName').default,
        shortName: getConfigDefinition('branding.shortName').default,
        primaryColor: getConfigDefinition('branding.primaryColor').default,
        backgroundColor: getConfigDefinition('branding.backgroundColor').default,
        locale: getConfigDefinition('i18n.defaultLocale').default,
        tenantSlug: null,
      });
    }
    const scope = { tenantId: tenant.id };
    const [appName, shortName, primaryColor, backgroundColor, locale] = await Promise.all([
      this.config.resolve('branding.appName', scope),
      this.config.resolve('branding.shortName', scope),
      this.config.resolve('branding.primaryColor', scope),
      this.config.resolve('branding.backgroundColor', scope),
      this.config.resolve('i18n.defaultLocale', scope),
    ]);
    return buildManifest({ appName, shortName, primaryColor, backgroundColor, locale, tenantSlug: tenant.slug });
  }
}
