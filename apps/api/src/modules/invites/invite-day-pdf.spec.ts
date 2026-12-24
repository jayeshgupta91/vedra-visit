/**
 * @file invite-day-pdf.spec.ts
 * @module invites
 *
 * Unit tests of the minimal visitors-of-the-day PDF (ADR-055): text made safe for the standard
 * fonts, the list rows (removed people and cancelled invites left out), times in the site zone,
 * and that a long list is a valid multi-page PDF.
 */
import type { Invite, InviteVisitor } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import {
  buildInviteDayPdf,
  fmtDay,
  fmtInviteWindow,
  inviteDayRows,
  pdfSafe,
} from './invite-day-pdf.js';

const TZ = 'Asia/Kolkata';

function person(over: Partial<InviteVisitor> = {}): InviteVisitor {
  return {
    visitId: '00000000-0000-7000-8000-000000000001',
    name: 'Rahul Sharma',
    mobileMasked: '98xxxxxx21',
    mobile: '9876543221',
    company: 'Acme',
    email: 'rahul@acme.test',
    state: 'INVITED',
    visitStatus: 'INVITED',
    badgeNo: null,
    checkInAt: null,
    checkOutAt: null,
    ...over,
  };
}

function invite(visitors: InviteVisitor[], over: Partial<Invite> = {}): Invite {
  return {
    id: '00000000-0000-7000-8000-0000000000aa',
    status: 'ACTIVE',
    site: { id: '00000000-0000-7000-8000-0000000000b1', name: 'HQ', timezone: TZ },
    gate: { id: '00000000-0000-7000-8000-0000000000c1', name: 'Main Gate' },
    visitorType: {
      id: '00000000-0000-7000-8000-0000000000d1',
      code: 'GUEST',
      name: 'Guest',
      color: '#1d4ed8',
    },
    host: { id: '00000000-0000-7000-8000-0000000000e1', name: 'Asha Rao', department: 'Sales' },
    createdBy: null,
    // 10:00-12:00 IST on 22 Dec 2026.
    expectedFrom: '2026-12-22T04:30:00.000Z',
    expectedTo: '2026-12-22T06:30:00.000Z',
    purpose: 'Meeting',
    purposeItemId: null,
    note: 'Room 3',
    cancelReason: null,
    cancelledAt: null,
    counts: { total: visitors.length, invited: 0, arrived: 0, cancelled: 0, noShow: 0 },
    visitors,
    canEdit: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...over,
  };
}

describe('pdfSafe', () => {
  it('keeps Latin-1 text and replaces what Helvetica cannot draw', () => {
    expect(pdfSafe('José Müller')).toBe('José Müller');
    expect(pdfSafe('“Hi” – it’s ₹500…')).toBe('"Hi" - it\'s Rs.500...');
    expect(pdfSafe('राम')).toBe('???');
    expect(pdfSafe('a\tb\nc')).toBe('a b c');
  });
});

describe('fmtDay / fmtInviteWindow', () => {
  it('writes the day as a calendar date', () => {
    expect(fmtDay('2026-12-22')).toBe('Tue, 22 Dec 2026');
  });

  it('shows times in the site zone, with dates over several days', () => {
    const days = invite([], { expectedTo: '2026-12-23T12:30:00.000Z' });
    expect(fmtInviteWindow(invite([]), '12h')).toBe('10:00 am-12:00 pm');
    expect(fmtInviteWindow(days, '12h')).toBe('22 Dec 10:00 am - 23 Dec 06:00 pm');
    expect(fmtInviteWindow(invite([]), '24h')).toBe('10:00-12:00');
    expect(fmtInviteWindow(days, '24h')).toBe('22 Dec 10:00 - 23 Dec 18:00');
  });

  it('prints "Any time" for an invite without a fixed time (ADR-057)', () => {
    expect(
      fmtInviteWindow(
        invite([], {
          expectedFrom: '2026-12-21T18:30:00.000Z',
          expectedTo: '2026-12-22T18:29:00.000Z',
        }),
        '12h',
      ),
    ).toBe('Any time');
  });
});

describe('inviteDayRows', () => {
  it('lists who is coming: time, name, mobile, company; removed people and cancelled invites left out', () => {
    const rows = inviteDayRows(
      [
        invite([
          person(),
          person({ name: 'Gone Person', state: 'CANCELLED', visitStatus: 'CANCELLED' }),
          person({ name: 'Masked Guest', mobile: undefined, company: null }),
          person({ name: 'Arrived Guest', state: 'ARRIVED', visitStatus: 'CHECKED_IN' }),
        ]),
        invite([person({ name: 'Cancelled Invite Guest' })], { status: 'CANCELLED' }),
      ],
      '12h',
    );
    expect(rows).toEqual([
      { time: '10:00 am-12:00 pm', name: 'Rahul Sharma', mobile: '9876543221', company: 'Acme' },
      { time: '10:00 am-12:00 pm', name: 'Masked Guest', mobile: '98xxxxxx21', company: '' },
      { time: '10:00 am-12:00 pm', name: 'Arrived Guest', mobile: '9876543221', company: 'Acme' },
    ]);
  });
});

describe('buildInviteDayPdf', () => {
  const base = {
    primaryColor: '#1d4ed8',
    date: '2026-12-22',
    hostName: 'Asha Rao',
    fullMobiles: true,
    timeFormat: '12h' as const,
  };
  const pages = (pdf: Buffer): number =>
    (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;

  it('makes a one-page PDF for an empty day', async () => {
    const pdf = await buildInviteDayPdf({ ...base, invites: [] });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages(pdf)).toBe(1);
  });

  it('breaks a long day over several pages', async () => {
    const many = Array.from({ length: 10 }, () =>
      invite(Array.from({ length: 20 }, (_, i) => person({ name: `Visitor ${i}` }))),
    );
    const pdf = await buildInviteDayPdf({ ...base, invites: many });
    expect(pages(pdf)).toBeGreaterThan(3);
  });
});
