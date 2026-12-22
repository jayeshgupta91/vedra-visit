/**
 * @file invite-rules.spec.ts
 * @module invites
 *
 * Unit tests of the pure invite rules (ADR-038): timing against "now" and `invite.maxDaysAhead`,
 * the audit label (no names), the edit diff (free text redacted) and the no-show cut-off.
 */
import { describe, expect, it } from 'vitest';
import {
  checkInviteTiming,
  inviteAuditLabel,
  inviteChanges,
  isInvitePastGrace,
} from './invite-rules.js';

const now = new Date('2026-12-18T10:00:00Z');
const min = (m: number) => new Date(now.getTime() + m * 60_000);

describe('checkInviteTiming', () => {
  it('accepts tomorrow, refuses a start in the past beyond the skew', () => {
    expect(
      checkInviteTiming({ expectedFrom: min(24 * 60), expectedTo: min(26 * 60) }, now, 30),
    ).toBeNull();
    expect(checkInviteTiming({ expectedFrom: min(-10), expectedTo: min(60) }, now, 30)).toBeNull();
    expect(checkInviteTiming({ expectedFrom: min(-20), expectedTo: min(60) }, now, 30)?.code).toBe(
      'INVITE_WINDOW_INVALID',
    );
  });

  it('lets an edit of a running invite keep its past start but not an ended window', () => {
    expect(
      checkInviteTiming({ expectedFrom: min(-120), expectedTo: min(60) }, now, 30, false),
    ).toBeNull();
    expect(
      checkInviteTiming({ expectedFrom: min(-120), expectedTo: min(-1) }, now, 30, false)?.code,
    ).toBe('INVITE_WINDOW_INVALID');
  });

  it('takes a whole-day invite for today although its start (00:00) has passed (ADR-057)', () => {
    const day = { expectedFrom: min(-600), expectedTo: min(800) };
    expect(checkInviteTiming(day, now, 30, true, true)).toBeNull();
    expect(checkInviteTiming(day, now, 30, true, false)?.code).toBe('INVITE_WINDOW_INVALID');
    // An ended day is still refused.
    expect(
      checkInviteTiming({ expectedFrom: min(-2000), expectedTo: min(-600) }, now, 30, true, true)
        ?.code,
    ).toBe('INVITE_WINDOW_INVALID');
  });

  it('enforces invite.maxDaysAhead', () => {
    const r = checkInviteTiming(
      { expectedFrom: min(31 * 1440), expectedTo: min(31 * 1440 + 60) },
      now,
      30,
    );
    expect(r?.code).toBe('INVITE_TOO_FAR_AHEAD');
    expect(r?.details).toEqual({ maxDaysAhead: 30 });
  });
});

describe('audit helpers', () => {
  it('labels with a date and a count only', () => {
    expect(inviteAuditLabel('2026-12-19', 3)).toBe('Invite 2026-12-19 (3 people)');
    expect(inviteAuditLabel('2026-12-19', 1)).toBe('Invite 2026-12-19 (1 person)');
  });

  it('diffs times and ids, redacts purpose and note', () => {
    const before = {
      expectedFrom: min(60),
      expectedTo: min(120),
      gateId: null,
      purpose: 'Meet Mr X',
      purposeItemId: null,
      note: null,
    };
    const changes = inviteChanges(before, {
      ...before,
      expectedTo: min(180),
      purpose: 'Meet Ms Y',
      note: 'Room 3',
    });
    expect(changes).toEqual([
      { field: 'expectedTo', from: min(120).toISOString(), to: min(180).toISOString() },
      { field: 'note', from: null, to: '[changed]' },
      { field: 'purpose', from: '[changed]', to: '[changed]' },
    ]);
    expect(inviteChanges(before, { ...before })).toEqual([]);
  });

  it('closes an invite only after the late grace', () => {
    expect(isInvitePastGrace(min(-240), 240, now)).toBe(false);
    expect(isInvitePastGrace(min(-241), 240, now)).toBe(true);
  });
});
