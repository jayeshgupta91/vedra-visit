/**
 * @file features/admin/org/siteModel.ts
 * @module web/features/admin/org
 *
 * Pure logic behind the Sites & gates screen (ADR-027): the site and gate form state, validation
 * with the SHARED Zod schemas (the API enforces the same ones), the timezone choices, and the
 * "can this gate be switched off" hints the cards use. No DOM, so it is unit tested directly.
 */
import {
  CreateGateSchema,
  CreateSiteSchema,
  UpdateGateSchema,
  UpdateSiteSchema,
  type CreateGate,
  type CreateSite,
  type SiteAdmin,
  type UpdateGate,
  type UpdateSite,
} from '@entrygate/shared';
import { collectIssues, optionalText, type OrgValidated } from './orgForm';

/** The tenant default: used when an admin does not choose a timezone. */
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

/** Text state of the site form. */
export interface SiteFormValues {
  code: string;
  name: string;
  address: string;
  timezone: string;
}

/** Text state of the gate form. */
export interface GateFormValues {
  code: string;
  name: string;
}

/** Empty site form (timezone preset to the default). */
export const EMPTY_SITE_FORM: SiteFormValues = {
  code: '',
  name: '',
  address: '',
  timezone: DEFAULT_TIMEZONE,
};

/** Empty gate form. */
export const EMPTY_GATE_FORM: GateFormValues = { code: '', name: '' };

/** The form values of an existing site (for editing). */
export function siteToForm(
  site: Pick<SiteAdmin, 'code' | 'name' | 'address' | 'timezone'>,
): SiteFormValues {
  return {
    code: site.code,
    name: site.name,
    address: site.address ?? '',
    timezone: site.timezone,
  };
}

/** True when `zone` is an IANA timezone this browser knows (the server checks again). */
export function isValidTimezone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone.trim() !== '';
  } catch {
    return false;
  }
}

/** A short list used when the browser cannot enumerate timezones. */
const FALLBACK_ZONES = [
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Australia/Sydney',
  'UTC',
];

/**
 * Timezone choices for the searchable select: every zone the browser knows, the default and the
 * current value always included (so an unusual stored zone still shows).
 *
 * @param current - The site's current timezone, when editing.
 */
export function timezoneOptions(current?: string): { value: string; label: string }[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  if (zones.length === 0) zones = FALLBACK_ZONES;
  const set = new Set([DEFAULT_TIMEZONE, ...(current ? [current] : []), ...zones]);
  return [...set].sort().map((z) => ({ value: z, label: z.replace(/_/g, ' ') }));
}

/** Builds and validates the "add site" body (the code is upper-cased by the schema). */
export function validateSiteCreate(v: SiteFormValues): OrgValidated<CreateSite> {
  const parsed = CreateSiteSchema.safeParse({
    code: v.code,
    name: v.name,
    address: optionalText(v.address),
    timezone: v.timezone,
  });
  if (!parsed.success) return { ok: false, errors: collectIssues(parsed.error.issues) };
  if (!isValidTimezone(parsed.data.timezone)) {
    return { ok: false, errors: { timezone: 'error.INVALID_TIMEZONE' } };
  }
  return { ok: true, data: parsed.data };
}

/** Builds and validates the "edit site" body (the code is fixed because it is in badge numbers). */
export function validateSiteUpdate(v: SiteFormValues): OrgValidated<UpdateSite> {
  const parsed = UpdateSiteSchema.safeParse({
    name: v.name,
    address: optionalText(v.address),
    timezone: v.timezone,
  });
  if (!parsed.success) return { ok: false, errors: collectIssues(parsed.error.issues) };
  if (!isValidTimezone(parsed.data.timezone)) {
    return { ok: false, errors: { timezone: 'error.INVALID_TIMEZONE' } };
  }
  return { ok: true, data: parsed.data };
}

/** Builds and validates the "add gate" body. */
export function validateGateCreate(v: GateFormValues): OrgValidated<CreateGate> {
  const parsed = CreateGateSchema.safeParse({ code: v.code, name: v.name });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collectIssues(parsed.error.issues) };
}

/** Builds and validates the "edit gate" body (name only). */
export function validateGateUpdate(v: GateFormValues): OrgValidated<UpdateGate> {
  const parsed = UpdateGateSchema.safeParse({ name: v.name });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: collectIssues(parsed.error.issues) };
}

/** Number of active gates of a site (shown as "2 of 3 gates active"). */
export function activeGateCount(site: Pick<SiteAdmin, 'gates'>): number {
  return site.gates.filter((g) => g.isActive).length;
}
