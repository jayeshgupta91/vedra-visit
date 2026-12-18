/**
 * @file features/notifications/notificationModel.spec.ts
 * @module web/features/notifications
 *
 * Unit tests: only app-internal paths are followed, events map to label keys, badge numbers are sane.
 */
import { describe, expect, it } from 'vitest';
import { badgeNumber, eventTitleKey, safeAppPath } from './notificationModel';

describe('safeAppPath', () => {
  it('keeps app paths with query and hash', () => {
    expect(safeAppPath('/host/approvals?visit=abc#x')).toBe('/host/approvals?visit=abc#x');
  });
  it.each([
    'https://evil.example/x',
    '//evil.example',
    'javascript:alert(1)',
    '/\\evil.example',
    'host/approvals',
    '/ok\nnot',
    '',
    null,
    undefined,
  ])('rejects %j', (url) => {
    expect(safeAppPath(url, '/fallback')).toBe('/fallback');
  });
});

describe('eventTitleKey', () => {
  it('maps known events and falls back for others', () => {
    expect(eventTitleKey('APPROVAL_REQUESTED')).toBe('notify.event.APPROVAL_REQUESTED');
    expect(eventTitleKey('SOMETHING_NEW')).toBe('notify.event.other');
  });
});

describe('badgeNumber', () => {
  it('is null while unknown and clamps otherwise', () => {
    expect(badgeNumber(undefined)).toBeNull();
    expect(badgeNumber(-3)).toBe(0);
    expect(badgeNumber(7.9)).toBe(7);
    expect(badgeNumber(5000)).toBe(999);
  });
});
