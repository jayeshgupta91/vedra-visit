/**
 * @file pwa.controller.ts
 * @module pwa
 *
 * `GET /pwa/manifest.webmanifest?tenant=<slug>`: PUBLIC (the browser fetches the manifest
 * before anyone signs in). Returns only branding values that the login page shows anyway;
 * an unknown or suspended slug gets the product default manifest, so the route cannot be used
 * to probe which tenants exist (same answer shape, no 404).
 */
import { Controller, Get, Header, Query } from '@nestjs/common';
import { type PwaManifest, PwaManifestQuerySchema } from '@entrygate/shared';
import { Public } from '../../common/auth/auth.decorators.js';
import { createZodDto } from '../../common/validation/zod-validation.pipe.js';
import { PwaService } from './pwa.service.js';

/** `?tenant=` query. */
class ManifestQueryDto extends createZodDto(PwaManifestQuerySchema) {}

/** Per-tenant Web App Manifest. */
@Controller('pwa')
@Public()
export class PwaController {
  /** @param pwa - Service. */
  constructor(private readonly pwa: PwaService) {}

  /** @returns The manifest JSON (`application/manifest+json`, cacheable for 5 minutes). */
  @Get('manifest.webmanifest')
  @Header('Content-Type', 'application/manifest+json; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  manifest(@Query() query: ManifestQueryDto): Promise<PwaManifest> {
    return this.pwa.manifest(query.tenant ?? null);
  }
}
