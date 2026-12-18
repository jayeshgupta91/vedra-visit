/**
 * @file pwa/tenantManifest.spec.ts
 * @module web/pwa
 *
 * Unit tests: the manifest link is switched safely (valid slugs only, existing link only, default kept).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { applyTenantManifest, isValidTenantSlug, tenantManifestUrl } from './tenantManifest';

afterEach(() => {
  document.head.innerHTML = '';
});

describe('tenant manifest link', () => {
  it('validates slugs', () => {
    expect(isValidTenantSlug('demo')).toBe(true);
    expect(isValidTenantSlug('acme-corp-2')).toBe(true);
    for (const bad of ['', 'Demo', 'a b', '../x', 'a?b=c', null, undefined, '-x'])
      expect(isValidTenantSlug(bad)).toBe(false);
  });

  it('points the existing link at the tenant manifest and remembers the default', () => {
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
    expect(applyTenantManifest('demo')).toBe(true);
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    expect(link?.getAttribute('href')).toBe(tenantManifestUrl('demo'));
    expect(link?.getAttribute('href')).toBe('/api/v1/pwa/manifest.webmanifest?tenant=demo');
    expect(link?.dataset['defaultHref']).toBe('/manifest.webmanifest');
    // Switching tenant keeps the ORIGINAL default.
    applyTenantManifest('acme');
    expect(link?.dataset['defaultHref']).toBe('/manifest.webmanifest');
  });

  it('leaves everything alone without a link or with a bad slug', () => {
    expect(applyTenantManifest('demo')).toBe(false);
    expect(document.querySelector('link[rel="manifest"]')).toBeNull();
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
    expect(applyTenantManifest('Bad Slug')).toBe(false);
    expect(document.querySelector('link')?.getAttribute('href')).toBe('/manifest.webmanifest');
  });
});
