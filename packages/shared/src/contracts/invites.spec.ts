/**
 * @file contracts/invites.spec.ts
 * @module shared/contracts
 *
 * Unit tests of the invite contract (Phase 2 Step 8, ADR-038): request schemas (window, people,
 * duplicates, mobile rule shared with the check-in) and the pure helpers both the guard's screen
 * and the API rely on (arrival window, per-person state, invite status, "created on behalf").
 */
import { describe, expect, it } from 'vitest';
import {
  CreateInviteSchema,
  UpdateInviteSchema,
  arrivalWindow,
  canArriveIn,
  deriveInviteStatus,
  inviteCreatedOnBehalf,
  inviteVisitorState,
  isAllDayWindow,
} from './invites.js';

const base = {
  siteId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  visitorTypeId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
  expectedFrom: '2026-12-19T10:00:00+05:30',
  expectedTo: '2026-12-19T12:00:00+05:30',
  purpose: 'Partnership discussion',
  visitors: [
    { name: 'Farhan Qureshi', mobile: '9811000104' },
    {
      name: 'Sneha Kulkarni',
      mobile: '9811000105',
      company: 'Bluepeak',
      email: 'Sneha@Example.com',
    },
  ],
};

describe('CreateInviteSchema', () => {
  it('accepts a valid invite and normalises the e-mail', () => {
    const parsed = CreateInviteSchema.parse(base);
    expect(parsed.visitors[1]?.email).toBe('sneha@example.com');
  });

  it('refuses an end before the start and a window over 7 days', () => {
    expect(CreateInviteSchema.safeParse({ ...base, expectedTo: base.expectedFrom }).success).toBe(
      false,
    );
    expect(
      CreateInviteSchema.safeParse({ ...base, expectedTo: '2026-12-27T10:00:01+05:30' }).success,
    ).toBe(false);
  });

  it('uses the check-in mobile rule and refuses the same mobile twice', () => {
    const bad = CreateInviteSchema.safeParse({
      ...base,
      visitors: [{ name: 'A Person', mobile: '12345' }],
    });
    expect(bad.success).toBe(false);
    const dup = CreateInviteSchema.safeParse({
      ...base,
      visitors: [
        { name: 'A Person', mobile: '9811000104' },
        { name: 'B Person', mobile: '9811000104' },
      ],
    });
    expect(dup.success).toBe(false);
    expect(dup.error?.issues[0]?.path).toEqual(['visitors', 1, 'mobile']);
  });

  it('needs 1 to 20 people and a purpose', () => {
    expect(CreateInviteSchema.safeParse({ ...base, visitors: [] }).success).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => ({
      name: `Person ${i}`,
      mobile: `98110${String(i).padStart(5, '0')}`,
    }));
    expect(CreateInviteSchema.safeParse({ ...base, visitors: many }).success).toBe(false);
    expect(CreateInviteSchema.safeParse({ ...base, purpose: ' ' }).success).toBe(false);
  });

  it('update schema checks the window too', () => {
    const { siteId: _s, visitorTypeId: _t, visitors: _v, ...rest } = base;
    expect(UpdateInviteSchema.safeParse(rest).success).toBe(true);
    expect(UpdateInviteSchema.safeParse({ ...rest, expectedTo: rest.expectedFrom }).success).toBe(
      false,
    );
  });
});

describe('arrivalWindow', () => {
  const w = {
    expectedFrom: new Date('2026-12-19T04:30:00Z'),
    expectedTo: new Date('2026-12-19T06:30:00Z'),
    earlyMinutes: 120,
    lateMinutes: 240,
  };
  const at = (iso: string) => arrivalWindow(w, new Date(iso)).state;

  it('classifies every phase, boundaries inclusive of the window', () => {
    expect(at('2026-12-19T02:29:59Z')).toBe('TOO_EARLY');
    expect(at('2026-12-19T02:30:00Z')).toBe('EARLY');
    expect(at('2026-12-19T04:30:00Z')).toBe('ON_TIME');
    expect(at('2026-12-19T06:30:00Z')).toBe('ON_TIME');
    expect(at('2026-12-19T06:30:01Z')).toBe('LATE');
    expect(at('2026-12-19T10:30:00Z')).toBe('LATE');
    expect(at('2026-12-19T10:30:01Z')).toBe('MISSED');
  });

  it('reports when the invite opens and closes', () => {
    const r = arrivalWindow(w, new Date('2026-12-19T00:00:00Z'));
    expect(r.opensAt.toISOString()).toBe('2026-12-19T02:30:00.000Z');
    expect(r.closesAt.toISOString()).toBe('2026-12-19T10:30:00.000Z');
  });

  it('allows arrival only early, on time or late', () => {
    expect(canArriveIn('TOO_EARLY')).toBe(false);
    expect(canArriveIn('EARLY')).toBe(true);
    expect(canArriveIn('ON_TIME')).toBe(true);
    expect(canArriveIn('LATE')).toBe(true);
    expect(canArriveIn('MISSED')).toBe(false);
  });
});

describe('invite states', () => {
  it('maps visit statuses to person states', () => {
    expect(inviteVisitorState('INVITED')).toBe('INVITED');
    expect(inviteVisitorState('CANCELLED')).toBe('CANCELLED');
    expect(inviteVisitorState('NO_SHOW')).toBe('NO_SHOW');
    for (const s of ['PENDING_APPROVAL', 'CHECKED_IN', 'CHECKED_OUT', 'REJECTED', 'BLOCKED']) {
      expect(inviteVisitorState(s)).toBe('ARRIVED');
    }
  });

  it('derives the invite status', () => {
    expect(deriveInviteStatus('ACTIVE', ['INVITED', 'ARRIVED'])).toBe('ACTIVE');
    expect(deriveInviteStatus('ACTIVE', ['ARRIVED', 'NO_SHOW', 'CANCELLED'])).toBe('COMPLETED');
    expect(deriveInviteStatus('ACTIVE', ['NO_SHOW', 'CANCELLED'])).toBe('EXPIRED');
    expect(deriveInviteStatus('ACTIVE', ['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
    // A host-cancelled invite stays cancelled whatever happens to its people.
    expect(deriveInviteStatus('CANCELLED', ['ARRIVED'])).toBe('CANCELLED');
  });
});

describe('inviteCreatedOnBehalf', () => {
  // The host is an employee and the creator a user: their ids always differ (the card's old bug).
  const host = { id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a01', name: 'Asha Rao', department: null };
  const user = (name: string) => ({ id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a02', name });

  it('is null for the host’s own invite, whatever the ids or letter case', () => {
    expect(inviteCreatedOnBehalf({ host, createdBy: user('Asha Rao') })).toBeNull();
    expect(inviteCreatedOnBehalf({ host, createdBy: user(' asha rao ') })).toBeNull();
    expect(inviteCreatedOnBehalf({ host, createdBy: null })).toBeNull();
  });

  it('returns the creator when an admin invited on the host’s behalf', () => {
    const admin = user('Admin User');
    expect(inviteCreatedOnBehalf({ host, createdBy: admin })).toBe(admin);
  });
});

describe('isAllDayWindow (ADR-057)', () => {
  it('is 00:00 to 23:59 of one day in the site zone', () => {
    const tz = 'Asia/Kolkata';
    expect(isAllDayWindow('2026-12-21T18:30:00Z', '2026-12-22T18:29:00Z', tz)).toBe(true);
    // A fixed time, or the same instants read in another zone, is not "any time".
    expect(isAllDayWindow('2026-12-22T04:30:00Z', '2026-12-22T06:30:00Z', tz)).toBe(false);
    expect(isAllDayWindow('2026-12-21T18:30:00Z', '2026-12-22T18:29:00Z', 'UTC')).toBe(false);
    // Two days from 00:00 to 23:59 is a multi-day window, not "any time that day".
    expect(isAllDayWindow('2026-12-21T18:30:00Z', '2026-12-23T18:29:00Z', tz)).toBe(false);
  });
});
