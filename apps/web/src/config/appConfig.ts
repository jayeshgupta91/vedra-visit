/**
 * @file config/appConfig.ts
 * @module web/config
 *
 * What the screens read through `useConfig()`: the behaviour flags and timings of the tenant,
 * derived from the config snapshot (`GET /config/snapshot`, kept current by `ConfigSync` and the
 * SSE `config.changed` event). Before the first snapshot arrives, and when the API has none, the
 * defaults below apply; they equal the registry defaults (packages/shared/src/config/registry.ts,
 * checked by appConfig.spec.ts), so an untouched tenant behaves exactly as it always did.
 *
 * This file is in the guard route's first download, so it must not import the registry (Zod):
 * the few defaults are repeated here and the spec keeps them honest.
 */
import { createContext, useContext, useMemo } from 'react';
import type { ConfigSnapshot, TimeFormat } from '@entrygate/shared';
import { useSnapshot } from './snapshotStore';

/** The behaviour flags and limits the screens use. */
export interface AppConfig {
  /** `pwa.guardAutoUpdateIdleMinutes`: guard tablets apply an app update after this idle time; 0 = off. */
  guardAutoUpdateIdleMinutes: number;
  /** `approval.callHostAfterSeconds`: the waiting screen shows "Call host" after this many seconds. */
  callHostAfterSeconds: number;
  /** `approval.defaultTimeoutMinutes`: host answer time without a policy; null = no time limit. */
  approvalDefaultTimeoutMinutes: number | null;
  /** `visit.checkoutUndoSeconds`: how long after a check-out the guard may undo it; 0 = no undo. */
  checkoutUndoSeconds: number;
  /** `visit.offlineCheckoutMaxHours`: an offline check-out keeps its own time when sent within this many hours. */
  offlineCheckoutMaxHours: number;
  /** `live.pollSeconds`: refresh interval when instant updates are off or unavailable. */
  pollSeconds: number;
  /** `live.sseEnabled`: whether the screens open the live (server-sent events) stream. */
  sseEnabled: boolean;
  /** `i18n.defaultLocale`: language of a device that has not chosen one. */
  defaultLocale: 'en' | 'hi';
  /** `i18n.enabledLocales`: languages users may switch to. */
  enabledLocales: readonly ('en' | 'hi')[];
  /** `i18n.timeFormat`: 12-hour or 24-hour times (lib/format.ts reads it too, ADR-063). */
  timeFormat: TimeFormat;
  /** `visit.photoRequired`: tenant/site/gate override; null = the visitor type decides. */
  photoRequiredOverride: boolean | null;
  /** `visit.requiresApproval`: override; null = the visitor type decides. */
  requiresApprovalOverride: boolean | null;
  /** `visit.maxDurationMinutes`: override; null = the visitor type decides. */
  maxDurationOverride: number | null;
  /** `invite.enabled`: hosts may pre-register visitors (invite entry points are hidden when off). */
  inviteEnabled: boolean;
  /** `invite.autoApprove`: invited visitors skip the host's approval at arrival. */
  inviteAutoApprove: boolean;
  /** `invite.shareDayList`: hosts may download / share their invites of a day as a PDF (ADR-055). */
  inviteShareDayList: boolean;
  /** `invite.maxDaysAhead`: how far ahead an invite can be booked. */
  inviteMaxDaysAhead: number;
  /** `invite.maxVisitorsPerInvite`: most people on one invite. */
  inviteMaxVisitors: number;
  /** `badge.signatureLines`: print visitor and employee signature lines on the pass. */
  badgeSignatureLines: boolean;
  /** `badge.shareEnabled`: "Share PDF" beside "Print badge" (ADR-064). */
  badgeShareEnabled: boolean;
  /**
   * `badge.instructions`, one entry per line; empty when `badge.instructionsEnabled` is off
   * (ADR-073).
   */
  passInstructions: readonly string[];
  /** `visit.consentCheckbox`: the guard must tick the visitor's consent (off: notice only). */
  consentCheckbox: boolean;
  /** `branding.appName`, or null to keep the built-in name. */
  brandAppName: string | null;
  /** `branding.logoUrl`, or null. */
  brandLogoUrl: string | null;
  /** `branding.primaryColor`, or null for the built-in blue. */
  brandPrimaryColor: string | null;
}

/** Defaults, equal to the registry defaults the API uses. */
export const DEFAULT_APP_CONFIG: AppConfig = {
  guardAutoUpdateIdleMinutes: 2,
  callHostAfterSeconds: 60,
  approvalDefaultTimeoutMinutes: null,
  checkoutUndoSeconds: 120,
  offlineCheckoutMaxHours: 24,
  pollSeconds: 5,
  sseEnabled: true,
  defaultLocale: 'en',
  enabledLocales: ['en', 'hi'],
  timeFormat: '12h',
  photoRequiredOverride: null,
  requiresApprovalOverride: null,
  maxDurationOverride: null,
  inviteEnabled: true,
  inviteAutoApprove: true,
  inviteShareDayList: true,
  inviteMaxDaysAhead: 30,
  inviteMaxVisitors: 20,
  badgeSignatureLines: true,
  badgeShareEnabled: false,
  passInstructions: [],
  consentCheckbox: false,
  brandAppName: null,
  brandLogoUrl: null,
  brandPrimaryColor: null,
};

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
function triState(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
function locale(value: unknown, fallback: 'en' | 'hi'): 'en' | 'hi' {
  return value === 'en' || value === 'hi' ? value : fallback;
}

/**
 * Builds the {@link AppConfig} from a snapshot. Defensive on purpose: a value of the wrong type
 * (an API/web version mismatch) falls back to the default instead of breaking a guard screen.
 *
 * @param snapshot - The snapshot, or null before it loaded.
 * @returns The effective config.
 */
export function deriveAppConfig(snapshot: ConfigSnapshot | null): AppConfig {
  if (!snapshot) return DEFAULT_APP_CONFIG;
  const v = snapshot.values;
  const locales = Array.isArray(v['i18n.enabledLocales'])
    ? (v['i18n.enabledLocales'] as unknown[]).filter(
        (l): l is 'en' | 'hi' => l === 'en' || l === 'hi',
      )
    : [];
  const D = DEFAULT_APP_CONFIG;
  return {
    ...D,
    guardAutoUpdateIdleMinutes: num(
      v['pwa.guardAutoUpdateIdleMinutes'],
      D.guardAutoUpdateIdleMinutes,
    ),
    callHostAfterSeconds: num(v['approval.callHostAfterSeconds'], D.callHostAfterSeconds),
    approvalDefaultTimeoutMinutes:
      typeof v['approval.defaultTimeoutMinutes'] === 'number'
        ? v['approval.defaultTimeoutMinutes']
        : null,
    checkoutUndoSeconds: num(v['visit.checkoutUndoSeconds'], D.checkoutUndoSeconds),
    offlineCheckoutMaxHours: num(v['visit.offlineCheckoutMaxHours'], D.offlineCheckoutMaxHours),
    pollSeconds: Math.max(3, num(v['live.pollSeconds'], D.pollSeconds)),
    sseEnabled: bool(v['live.sseEnabled'], D.sseEnabled),
    defaultLocale: locale(v['i18n.defaultLocale'], D.defaultLocale),
    enabledLocales: locales.length > 0 ? locales : D.enabledLocales,
    timeFormat: v['i18n.timeFormat'] === '24h' ? '24h' : D.timeFormat,
    photoRequiredOverride: triState(v['visit.photoRequired']),
    requiresApprovalOverride: triState(v['visit.requiresApproval']),
    maxDurationOverride:
      typeof v['visit.maxDurationMinutes'] === 'number' ? v['visit.maxDurationMinutes'] : null,
    inviteEnabled: bool(v['invite.enabled'], D.inviteEnabled),
    inviteAutoApprove: bool(v['invite.autoApprove'], D.inviteAutoApprove),
    inviteShareDayList: bool(v['invite.shareDayList'], D.inviteShareDayList),
    inviteMaxDaysAhead: num(v['invite.maxDaysAhead'], D.inviteMaxDaysAhead),
    inviteMaxVisitors: num(v['invite.maxVisitorsPerInvite'], D.inviteMaxVisitors),
    badgeSignatureLines: bool(v['badge.signatureLines'], D.badgeSignatureLines),
    badgeShareEnabled: bool(v['badge.shareEnabled'], D.badgeShareEnabled),
    passInstructions:
      v['badge.instructionsEnabled'] === true
        ? (text(v['badge.instructions']) ?? '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
        : D.passInstructions,
    consentCheckbox: bool(v['visit.consentCheckbox'], D.consentCheckbox),
    brandAppName: text(v['branding.appName']),
    brandLogoUrl: text(v['branding.logoUrl']),
    brandPrimaryColor: text(v['branding.primaryColor']),
  };
}

/** Lets tests (and previews) pin a config instead of the snapshot. */
const ConfigOverrideContext = createContext<AppConfig | null>(null);

/** Provides a fixed config to its subtree (tests). The app itself reads the snapshot store. */
export const AppConfigProvider = ConfigOverrideContext.Provider;

/**
 * Reads behaviour flags and limits from the config snapshot. Never hard-code them
 * (CONVENTIONS §7). Re-renders when the snapshot changes (admin edit, SSE `config.changed`).
 */
export function useConfig(): AppConfig {
  const pinned = useContext(ConfigOverrideContext);
  const snapshot = useSnapshot();
  return useMemo(() => pinned ?? deriveAppConfig(snapshot), [pinned, snapshot]);
}
