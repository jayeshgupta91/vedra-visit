/**
 * @file pwa/tenantManifest.ts
 * @module web/pwa
 *
 * Points the page's `<link rel="manifest">` at the per-tenant manifest
 * (`GET /api/v1/pwa/manifest.webmanifest?tenant=<slug>`, ADR-034, built from `branding.*`) once the
 * tenant is known, so "Install app" installs the tenant's name and colours (ROADMAP Step 7).
 *
 * How it stays safe:
 *   - vite-plugin-pwa writes the static `/manifest.webmanifest` link into the built `index.html`;
 *     that link is the fallback. This only CHANGES that existing link (it never creates one, so the
 *     dev server, which has no link and no API at that path under mock mode, is untouched) and keeps
 *     the original href in `data-default-href`.
 *   - the slug is checked against the tenant-slug pattern and URL-encoded before it is used.
 *   - the slug (not personal data: it is the public organisation code of the login form) is kept in
 *     localStorage, so a cold start of the installed app, before anyone signs in, already uses the
 *     tenant's manifest.
 * An unknown slug is not an error: the API answers the product default manifest (no 404, so slugs
 * cannot be probed).
 */
import { useEffect } from 'react';
import { API_BASE } from '@/api/client';

/** localStorage key of the last known tenant slug. */
export const TENANT_SLUG_KEY = 'eg.tenant.slug';

/** Tenant slugs are lowercase kebab-case (`tenants.slug`). */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * @param slug - A candidate tenant slug.
 * @returns True when it may be put in the manifest URL.
 */
export function isValidTenantSlug(slug: string | null | undefined): slug is string {
  return typeof slug === 'string' && SLUG_PATTERN.test(slug);
}

/**
 * @param slug - A valid tenant slug.
 * @returns The manifest URL for the tenant.
 */
export function tenantManifestUrl(slug: string): string {
  return `${API_BASE}/pwa/manifest.webmanifest?tenant=${encodeURIComponent(slug)}`;
}

/**
 * Switches the manifest link to the tenant's manifest.
 *
 * @param slug - The tenant slug; null or an invalid value leaves the link alone.
 * @param doc - The document (tests pass a jsdom document).
 * @returns True when the link now points at the tenant's manifest.
 */
export function applyTenantManifest(
  slug: string | null | undefined,
  doc: Document = document,
): boolean {
  if (!isValidTenantSlug(slug)) return false;
  const link = doc.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!link) return false;
  if (!link.dataset['defaultHref']) link.dataset['defaultHref'] = link.getAttribute('href') ?? '';
  const href = tenantManifestUrl(slug);
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  return true;
}

/** Applies the slug remembered from the last session (call once at start, before sign-in). */
export function applyStoredTenantManifest(): void {
  try {
    applyTenantManifest(localStorage.getItem(TENANT_SLUG_KEY));
  } catch {
    // Storage blocked: the static manifest stays.
  }
}

/**
 * Hook: once the signed-in user's tenant is known, remember it and point the manifest at it.
 *
 * @param slug - `user.tenant.slug`, or undefined while signed out.
 */
export function useTenantManifest(slug: string | undefined): void {
  useEffect(() => {
    if (!isValidTenantSlug(slug)) return;
    try {
      localStorage.setItem(TENANT_SLUG_KEY, slug);
    } catch {
      // Not persisted: only the next cold start is affected.
    }
    applyTenantManifest(slug);
  }, [slug]);
}
