/**
 * @file push-payload.spec.ts
 * @module notifications
 *
 * Unit tests of the push payload builder and endpoint allow-list (ADR-034, CLAUDE.md rule 5):
 * payloads carry ids, codes and rendered whitelisted text only; unknown keys cannot slip in;
 * subscriptions may only point at real push services over https.
 */
import { renderTemplate, unknownTemplatePlaceholders } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { buildPushPayload, isAllowedPushEndpoint, notificationUrl, renderNotification } from './push-payload.js';

const VISIT = '0193a0b1-0000-7000-8000-000000000001';
const NOTE = '0193a0b1-0000-7000-8000-0000000000aa';

describe('buildPushPayload', () => {
  it('builds an approval payload with actions, tag and deep link', () => {
    const p = buildPushPayload({ id: NOTE, event: 'APPROVAL_REQUESTED', title: 'T', body: 'B', visitId: VISIT, approvalId: null, badgeCount: 2 });
    expect(p).toEqual({
      v: 1,
      id: NOTE,
      event: 'APPROVAL_REQUESTED',
      title: 'T',
      body: 'B',
      tag: `visit-${VISIT}`,
      url: `/host/approvals?visit=${VISIT}`,
      visitId: VISIT,
      approvalId: null,
      actions: ['APPROVE', 'REJECT'],
      badgeCount: 2,
    });
  });

  it('has no actions for other events and clips long texts', () => {
    const p = buildPushPayload({ id: NOTE, event: 'OVERSTAY', title: 'x'.repeat(300), body: 'y'.repeat(900), visitId: null, approvalId: null });
    expect(p.actions).toEqual([]);
    expect(p.title.length).toBe(120);
    expect(p.body.length).toBe(500);
    expect(p.tag).toBe(`n-${NOTE}`);
    expect(p.url).toBe('/notifications');
    // Only the whitelisted keys exist: nothing personal can be added by mistake.
    expect(Object.keys(p).sort()).toEqual(
      ['actions', 'approvalId', 'badgeCount', 'body', 'event', 'id', 'tag', 'title', 'url', 'v', 'visitId'].sort(),
    );
  });

  it('routes visit events to the visit page', () => {
    expect(notificationUrl('VISITOR_ARRIVED', VISIT)).toBe(`/visits/${VISIT}`);
  });
});

describe('templates', () => {
  it('renders whitelisted placeholders and falls back to the built-in text', () => {
    const vars = { visitorType: 'Vendor', gate: 'Main gate', badgeNo: 'HQ-1', minutes: 12 };
    expect(renderNotification(null, 'OVERSTAY', vars)).toEqual({
      title: 'Visitor overstaying',
      body: 'Visit HQ-1 is 12 min past the expected time.',
    });
    expect(renderNotification({ title: '{{visitorType}} here', body: 'At {{gate}}' }, 'VISITOR_ARRIVED', vars)).toEqual({
      title: 'Vendor here',
      body: 'At Main gate',
    });
  });

  it('never renders an unknown placeholder and lists it for validation', () => {
    expect(renderTemplate('Hi {{visitorName}}', {})).toBe('Hi');
    expect(unknownTemplatePlaceholders('{{visitorName}} at {{gate}}')).toEqual(['visitorName']);
  });
});

describe('isAllowedPushEndpoint', () => {
  it('accepts the browser push services over https', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
  });

  it('refuses other hosts, plain http, ports, credentials and look-alikes', () => {
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://user:pw@fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://evil.example.com/fcm.googleapis.com')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isAllowedPushEndpoint('not a url')).toBe(false);
  });
});
