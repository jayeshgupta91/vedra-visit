/**
 * @file pwa-manifest.spec.ts
 * @module pwa
 *
 * Unit tests of the per-tenant Web App Manifest builder (ADR-034).
 */
import { describe, expect, it } from 'vitest';
import { buildManifest } from './pwa-manifest.js';

describe('buildManifest', () => {
  it('uses the tenant branding and keeps each tenant a separate install', () => {
    const m = buildManifest({
      appName: 'Acme Visitors',
      shortName: 'Acme',
      primaryColor: '#123456',
      backgroundColor: '#fafafa',
      locale: 'hi',
      tenantSlug: 'acme',
    });
    expect(m).toMatchObject({
      id: '/?tenant=acme',
      start_url: '/?tenant=acme',
      scope: '/',
      name: 'Acme Visitors',
      short_name: 'Acme',
      theme_color: '#123456',
      background_color: '#fafafa',
      lang: 'hi-IN',
      display: 'standalone',
    });
    expect(m.icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect(m.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  });

  it('builds the product default without a tenant', () => {
    const m = buildManifest({
      appName: 'Vedra Visit',
      shortName: 'Vedra Visit',
      primaryColor: '#1d4ed8',
      backgroundColor: '#ffffff',
      locale: 'en',
      tenantSlug: null,
    });
    expect(m.start_url).toBe('/');
    expect(m.lang).toBe('en-IN');
  });
});
