/**
 * @file pwa/pushPayload.spec.ts
 * @module web/pwa
 *
 * Unit tests of the service worker's push logic: payload validation (privacy-strict shape), the
 * generic fallback texts, notification buttons and where a click opens the app.
 */
import { describe, expect, it } from 'vitest';
import {
  buildNotification,
  clickTarget,
  parsePushPayload,
  safePath,
  workerLanguage,
} from './pushPayload';

const ID = '00000000-0000-4000-8000-000000000001';
const VISIT = '00000000-0000-4000-8000-000000000002';
const valid = {
  v: 1,
  id: ID,
  event: 'APPROVAL_REQUESTED',
  title: 'Visitor waiting',
  body: 'A Vendor is waiting at Main Gate.',
  tag: `approval:${VISIT}`,
  url: `/host/approvals?visit=${VISIT}`,
  visitId: VISIT,
  approvalId: null,
  actions: ['APPROVE', 'REJECT'],
  badgeCount: 3,
};

describe('parsePushPayload', () => {
  it('accepts a valid v1 payload', () => {
    expect(parsePushPayload(valid)).toMatchObject({ event: 'APPROVAL_REQUESTED', badgeCount: 3 });
  });
  it.each([
    ['wrong version', { ...valid, v: 2 }],
    ['not an object', 'text'],
    ['null', null],
    ['bad id', { ...valid, id: 'x' }],
    ['bad visit id', { ...valid, visitId: 'nope' }],
    ['missing tag', { ...valid, tag: '' }],
    ['missing visitId key', (({ visitId: _v, ...rest }) => rest)(valid)],
    ['oversized title', { ...valid, title: 'x'.repeat(121) }],
  ])('rejects %s', (_name, raw) => {
    expect(parsePushPayload(raw)).toBeNull();
  });
  it('drops unknown actions and an unsafe url', () => {
    const p = parsePushPayload({
      ...valid,
      actions: ['APPROVE', 'DELETE'],
      url: 'https://evil.example',
    });
    expect(p?.actions).toEqual(['APPROVE']);
    expect(p?.url).toBe('/');
  });
  it('treats a bad badge count as unknown', () => {
    expect(parsePushPayload({ ...valid, badgeCount: -1 })?.badgeCount).toBeNull();
    expect(parsePushPayload({ ...valid, badgeCount: null })?.badgeCount).toBeNull();
  });
});

describe('buildNotification', () => {
  it('shows the payload text, replaces by tag and offers both buttons', () => {
    const n = buildNotification(parsePushPayload(valid), 'en');
    expect(n.title).toBe('Visitor waiting');
    expect(n.options.tag).toBe(`approval:${VISIT}`);
    expect(n.options.actions.map((a) => a.action)).toEqual(['approve', 'reject']);
    expect(n.options.data.visitId).toBe(VISIT);
  });
  it('falls back to the generic table when the text is empty', () => {
    const n = buildNotification(parsePushPayload({ ...valid, title: '', body: ' ' }), 'hi');
    expect(n.title).toBe('विज़िटर इंतज़ार में');
    expect(n.options.actions[0]?.title).toBe('मंज़ूर करें');
  });
  it('still shows something for a malformed or unknown payload', () => {
    const bad = buildNotification(null, 'en');
    expect(bad.title).toBe('Vedra Visit');
    expect(bad.options.actions).toEqual([]);
    const unknown = buildNotification(
      parsePushPayload({ ...valid, event: 'NEW_THING', title: '', body: '' }),
      'en',
    );
    expect(unknown.options.body).toBe('You have a new notification.');
  });
});

describe('call-like approval notifications', () => {
  it.each(['APPROVAL_REQUESTED', 'APPROVAL_ESCALATED', 'APPROVAL_CALL_HOST'])(
    'stays on screen, re-alerts and vibrates for %s',
    (event) => {
      const n = buildNotification(
        parsePushPayload({ ...valid, event, tag: 'something-else' }),
        'en',
      );
      expect(n.options.requireInteraction).toBe(true);
      expect(n.options.renotify).toBe(true);
      expect(n.options.silent).toBe(false);
      expect(n.options.tag).toBe(`approval:${VISIT}`);
      expect(n.options.vibrate).toEqual([500, 250, 500, 250, 500, 250, 500]);
      expect(n.options.data.url).toBe(`/host/approvals?visit=${VISIT}`);
    },
  );
  it('is a plain notice for other events, and for a request with no visit', () => {
    const done = buildNotification(parsePushPayload({ ...valid, event: 'APPROVAL_DECIDED' }), 'en');
    expect(done.options.requireInteraction).toBe(false);
    expect(done.options.vibrate).toEqual([]);
    const noVisit = buildNotification(parsePushPayload({ ...valid, visitId: null }), 'en');
    expect(noVisit.options.requireInteraction).toBe(false);
  });
});

describe('clickTarget', () => {
  const data = { url: `/host/approvals?visit=${VISIT}`, visitId: VISIT };
  it('opens the deep link on a plain click', () => {
    expect(clickTarget(data, '')).toBe(data.url);
  });
  it('opens the decision page for the buttons without deciding anything', () => {
    // Both buttons open the ring screen of that visit; neither pre-selects an answer.
    expect(clickTarget(data, 'approve')).toBe(`/host/approvals?visit=${VISIT}`);
    expect(clickTarget(data, 'reject')).toBe(`/host/approvals?visit=${VISIT}`);
  });
  it('never opens another origin', () => {
    expect(clickTarget({ url: '//evil.example', visitId: null }, '')).toBe('/');
    expect(clickTarget({ url: 'https://evil.example' }, 'approve')).toBe('/');
    expect(safePath('/ok')).toBe('/ok');
  });
});

describe('workerLanguage', () => {
  it('uses Hindi only for Hindi browsers', () => {
    expect(workerLanguage('hi-IN')).toBe('hi');
    expect(workerLanguage('en-US')).toBe('en');
    expect(workerLanguage(undefined)).toBe('en');
  });
});
