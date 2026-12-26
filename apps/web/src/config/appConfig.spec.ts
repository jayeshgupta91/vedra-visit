/**
 * @file config/appConfig.spec.ts
 * @module web/config
 *
 * The built-in fallback config (used before the first snapshot and offline) must equal the
 * registry defaults the API uses, so an untouched tenant behaves the same with or without a
 * snapshot; `deriveAppConfig` reads snapshot values and ignores values of the wrong type.
 */
import { describe, expect, it } from 'vitest';
import { CONFIG_REGISTRY, type ConfigSnapshot } from '@entrygate/shared';
import { DEFAULT_APP_CONFIG, deriveAppConfig } from './appConfig';
import { effectiveVisitFlags } from './visitFlags';

function snapshotWith(values: Record<string, unknown>): ConfigSnapshot {
  return {
    version: 1,
    scope: { siteId: null, gateId: null, roleCode: 'GUARD' },
    values,
    visitorTypeValues: {},
    labels: {},
    lookups: [],
  };
}

const defaultOf = (key: string): unknown => CONFIG_REGISTRY.find((d) => d.key === key)?.default;

describe('DEFAULT_APP_CONFIG', () => {
  it('equals the registry defaults', () => {
    expect(DEFAULT_APP_CONFIG.callHostAfterSeconds).toBe(
      defaultOf('approval.callHostAfterSeconds'),
    );
    expect(DEFAULT_APP_CONFIG.pollSeconds).toBe(defaultOf('live.pollSeconds'));
    expect(DEFAULT_APP_CONFIG.approvalDefaultTimeoutMinutes).toBe(
      defaultOf('approval.defaultTimeoutMinutes'),
    );
    expect(DEFAULT_APP_CONFIG.checkoutUndoSeconds).toBe(defaultOf('visit.checkoutUndoSeconds'));
    expect(DEFAULT_APP_CONFIG.offlineCheckoutMaxHours).toBe(
      defaultOf('visit.offlineCheckoutMaxHours'),
    );
    expect(DEFAULT_APP_CONFIG.sseEnabled).toBe(defaultOf('live.sseEnabled'));
    expect(DEFAULT_APP_CONFIG.inviteEnabled).toBe(defaultOf('invite.enabled'));
    expect(DEFAULT_APP_CONFIG.inviteAutoApprove).toBe(defaultOf('invite.autoApprove'));
    expect(DEFAULT_APP_CONFIG.inviteShareDayList).toBe(defaultOf('invite.shareDayList'));
    expect(DEFAULT_APP_CONFIG.inviteMaxDaysAhead).toBe(defaultOf('invite.maxDaysAhead'));
    expect(DEFAULT_APP_CONFIG.inviteMaxVisitors).toBe(defaultOf('invite.maxVisitorsPerInvite'));
    expect(DEFAULT_APP_CONFIG.guardAutoUpdateIdleMinutes).toBe(
      defaultOf('pwa.guardAutoUpdateIdleMinutes'),
    );
    expect(DEFAULT_APP_CONFIG.defaultLocale).toBe(defaultOf('i18n.defaultLocale'));
    expect(DEFAULT_APP_CONFIG.timeFormat).toBe(defaultOf('i18n.timeFormat'));
    expect([...DEFAULT_APP_CONFIG.enabledLocales]).toEqual(defaultOf('i18n.enabledLocales'));
    expect(DEFAULT_APP_CONFIG.photoRequiredOverride).toBe(defaultOf('visit.photoRequired'));
    expect(DEFAULT_APP_CONFIG.requiresApprovalOverride).toBe(defaultOf('visit.requiresApproval'));
    expect(DEFAULT_APP_CONFIG.maxDurationOverride).toBe(defaultOf('visit.maxDurationMinutes'));
    expect(DEFAULT_APP_CONFIG.badgeSignatureLines).toBe(defaultOf('badge.signatureLines'));
    expect(DEFAULT_APP_CONFIG.badgeShareEnabled).toBe(defaultOf('badge.shareEnabled'));
    expect(DEFAULT_APP_CONFIG.passInstructions).toEqual([]);
    expect(defaultOf('badge.instructionsEnabled')).toBe(false);
    expect(DEFAULT_APP_CONFIG.consentCheckbox).toBe(defaultOf('visit.consentCheckbox'));
  });
});

describe('deriveAppConfig', () => {
  it('returns the defaults without a snapshot', () => {
    expect(deriveAppConfig(null)).toBe(DEFAULT_APP_CONFIG);
  });

  it('reads values from the snapshot', () => {
    const config = deriveAppConfig(
      snapshotWith({
        'approval.callHostAfterSeconds': 30,
        'live.pollSeconds': 10,
        'live.sseEnabled': false,
        'i18n.defaultLocale': 'hi',
        'i18n.enabledLocales': ['hi'],
        'i18n.timeFormat': '24h',
        'visit.photoRequired': true,
        'branding.appName': 'Acme Gate',
      }),
    );
    expect(config.callHostAfterSeconds).toBe(30);
    expect(config.pollSeconds).toBe(10);
    expect(config.sseEnabled).toBe(false);
    expect(config.defaultLocale).toBe('hi');
    expect(config.enabledLocales).toEqual(['hi']);
    expect(config.timeFormat).toBe('24h');
    expect(config.photoRequiredOverride).toBe(true);
    expect(config.brandAppName).toBe('Acme Gate');
  });

  it('reads the safety instructions line by line, only while they are on', () => {
    const lines = (on: unknown, text: unknown) =>
      deriveAppConfig(snapshotWith({ 'badge.instructionsEnabled': on, 'badge.instructions': text }))
        .passInstructions;
    expect(lines(true, ' No smoking \n\nNo mobile\r\n')).toEqual(['No smoking', 'No mobile']);
    expect(lines(false, 'No smoking')).toEqual([]);
    expect(lines(true, 5)).toEqual([]);
  });

  it('falls back to the default for a value of the wrong type', () => {
    const config = deriveAppConfig(
      snapshotWith({
        'approval.callHostAfterSeconds': 'soon',
        'live.sseEnabled': 'yes',
        'i18n.enabledLocales': ['fr'],
      }),
    );
    expect(config.callHostAfterSeconds).toBe(DEFAULT_APP_CONFIG.callHostAfterSeconds);
    expect(config.sseEnabled).toBe(true);
    expect(config.enabledLocales).toEqual(DEFAULT_APP_CONFIG.enabledLocales);
  });

  it('never polls faster than every 3 seconds', () => {
    expect(deriveAppConfig(snapshotWith({ 'live.pollSeconds': 1 })).pollSeconds).toBe(3);
  });
});

describe('effectiveVisitFlags', () => {
  const type = {
    requiresApproval: false,
    photoRequired: true,
    maxDurationMinutes: 120,
    maxStayEnabled: true,
  };
  it('uses the visitor type unless a tenant, site or gate override forces a value', () => {
    expect(effectiveVisitFlags(type, DEFAULT_APP_CONFIG)).toMatchObject({
      requiresApproval: false,
      photoRequired: true,
      maxDurationMinutes: 120,
    });
    expect(
      effectiveVisitFlags(type, {
        ...DEFAULT_APP_CONFIG,
        photoRequiredOverride: false,
        requiresApprovalOverride: true,
        maxDurationOverride: 30,
      }),
    ).toMatchObject({ requiresApproval: true, photoRequired: false, maxDurationMinutes: 30 });
  });

  it('has no limit when the type switched its maximum stay off, even with an override', () => {
    const off = { ...type, maxStayEnabled: false };
    expect(effectiveVisitFlags(off, DEFAULT_APP_CONFIG).maxDurationMinutes).toBeNull();
    expect(
      effectiveVisitFlags(off, { ...DEFAULT_APP_CONFIG, maxDurationOverride: 30 })
        .maxDurationMinutes,
    ).toBeNull();
  });
});
