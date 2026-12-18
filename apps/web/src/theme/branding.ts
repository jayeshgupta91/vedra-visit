/**
 * @file theme/branding.ts
 * @module web/theme
 *
 * The tenant's branding: app name, brand colour, logo. SYSTEM_DESIGN §9.1 "Branded" requires each
 * client to see its own colours and name, so everything that shows branding reads this object (via
 * `useBranding()`), never a hard-coded colour. The values come from the config snapshot
 * (`branding.appName`, `branding.logoUrl`, `branding.primaryColor`, resolved for the user's site);
 * until a snapshot exists, and on the login page, the Vedra Visit defaults apply.
 * TODO(step-7): the per-tenant manifest + icons.
 */
import { createContext, useContext, useMemo } from 'react';
import { deriveAppConfig } from '@/config/appConfig';
import { useSnapshot } from '@/config/snapshotStore';

/** Per-tenant branding values. */
export interface Branding {
  /** Product / tenant app name shown in headers and the login page. */
  appName: string;
  /** Company that makes the product, shown as "by ..." on the login page. */
  companyName: string;
  /** Primary brand colour (hex). Drives AntD `colorPrimary` and the browser theme colour. */
  primaryColor: string;
  /** Optional logo URL; when absent the app shows the name only. */
  logoUrl?: string;
}

/** The product's own default branding: Vedra Visit by Vedra Tech. */
export const DEFAULT_BRANDING: Branding = {
  appName: 'Vedra Visit',
  companyName: 'Vedra Tech',
  primaryColor: '#1d4ed8',
  // The Vedra Tech mark (brand kit), served from public/brand/ and precached for offline use.
  logoUrl: '/brand/vedra-mark.svg',
};

/** Lets tests pin the branding instead of the snapshot. */
const BrandingContext = createContext<Branding | null>(null);

/** Provides fixed branding to a subtree (tests). The app itself reads the snapshot store. */
export const BrandingProvider = BrandingContext.Provider;

/** Reads the tenant branding (snapshot values over the defaults). */
export function useBranding(): Branding {
  const pinned = useContext(BrandingContext);
  const snapshot = useSnapshot();
  return useMemo(() => {
    if (pinned) return pinned;
    const config = deriveAppConfig(snapshot);
    return {
      ...DEFAULT_BRANDING,
      appName: config.brandAppName ?? DEFAULT_BRANDING.appName,
      primaryColor: config.brandPrimaryColor ?? DEFAULT_BRANDING.primaryColor,
      // `null` in the snapshot means "no custom logo": keep the product logo.
      logoUrl: config.brandLogoUrl ?? DEFAULT_BRANDING.logoUrl,
    };
  }, [pinned, snapshot]);
}
