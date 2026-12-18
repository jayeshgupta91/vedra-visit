/**
 * @file pwa-manifest.ts
 * @module pwa
 *
 * Pure builder of the per-tenant Web App Manifest (ROADMAP Step 7, ADR-034): the installed app
 * shows the tenant's name and colours (`branding.*`). Icons and shortcuts stay the product's:
 * they are static assets of the web build, and an admin-supplied logo URL is not guaranteed to
 * be a square PNG of the sizes an installable app needs. Unit-tested in pwa-manifest.spec.ts.
 */
import type { PwaManifest, PwaManifestIcon } from '@entrygate/shared';

/** Branding values the manifest uses. */
export interface ManifestBranding {
  appName: string;
  shortName: string;
  primaryColor: string;
  backgroundColor: string;
  locale: string;
  /** Tenant slug (null = the product default manifest). */
  tenantSlug: string | null;
}

const ICON_192: PwaManifestIcon = { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' };

/** The locale tag the manifest declares (`en` → `en-IN`: the product's market). */
function langTag(locale: string): string {
  return locale.includes('-') ? locale : `${locale}-IN`;
}

/**
 * @param b - Branding values.
 * @returns The manifest. `id` and `start_url` carry the tenant slug so two tenants' apps
 *          installed on one device stay separate installs.
 */
export function buildManifest(b: ManifestBranding): PwaManifest {
  const suffix = b.tenantSlug ? `?tenant=${encodeURIComponent(b.tenantSlug)}` : '';
  return {
    id: `/${suffix}`,
    name: b.appName,
    short_name: b.shortName,
    description: `${b.appName}: visitor check-in and approvals.`,
    theme_color: b.primaryColor,
    background_color: b.backgroundColor,
    display: 'standalone',
    orientation: 'any',
    start_url: `/${suffix}`,
    scope: '/',
    lang: langTag(b.locale),
    icons: [
      ICON_192,
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Check-in', url: '/guard/check-in', icons: [ICON_192] },
      { name: 'Check-out', url: '/guard/check-out', icons: [ICON_192] },
      { name: 'Inside now', url: '/guard/inside', icons: [ICON_192] },
      { name: 'My approvals', url: '/host/approvals', icons: [ICON_192] },
    ],
  };
}
