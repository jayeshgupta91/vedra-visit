/**
 * @file theme/branding.ts
 * @module web/theme
 *
 * The tenant's branding: app name, brand colour, logo. Today a static default; SYSTEM_DESIGN
 * §9.1 "Branded" requires each client to see its own colours and name, so everything that
 * shows branding reads this object (via `useBranding()`), never a hard-coded colour.
 * TODO(step-2): replace the default with `branding.*` from the config snapshot
 * (and TODO(step-7) the per-tenant manifest + icons).
 */
import { createContext, useContext } from 'react';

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

const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

/** Provides branding to the theme and the layouts. */
export const BrandingProvider = BrandingContext.Provider;

/** Reads the tenant branding. */
export function useBranding(): Branding {
  return useContext(BrandingContext);
}
