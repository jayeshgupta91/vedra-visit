/**
 * @file features/visit/BadgeCard.spec.tsx
 * @module web/features/visit
 *
 * The printed visitor pass shows the check-in time, and blank signature lines for the visitor
 * and the employee when `badge.signatureLines` is on (the default); an admin can turn them off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import type { VisitSummary } from '@entrygate/shared';
import '@/i18n/screens';
import { formatTime } from '@/lib/format';
import { AppConfigProvider, DEFAULT_APP_CONFIG } from '@/config/appConfig';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { BadgeCard } from './BadgeCard';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const VISIT: VisitSummary = {
  id: id(1),
  status: 'CHECKED_IN',
  badgeNo: 'HQ-261219-0007',
  qrToken: 'token',
  visitor: { id: id(2), fullName: 'Asha Verma', mobileMasked: '98•••••210', photoFileId: null },
  visitorType: { id: id(3), code: 'VISITOR', name: 'Visitor', color: '#1d4ed8' },
  host: { id: id(4), name: 'Rohan Mehta', department: 'Engineering' },
  purpose: 'Meeting',
  gateIn: null,
  gateOut: null,
  createdAt: '2026-12-19T09:00:00.000Z',
  checkInAt: '2026-12-19T09:00:00.000Z',
  checkOutAt: null,
  expectedOutAt: '2026-12-19T17:00:00.000Z',
  overstay: false,
  approvalRequestedAt: null,
};

function renderBadge(signatureLines: boolean) {
  return renderWithUser(
    <AppConfigProvider value={{ ...DEFAULT_APP_CONFIG, badgeSignatureLines: signatureLines }}>
      <BadgeCard visit={VISIT} orgName="Demo Corp" />
    </AppConfigProvider>,
    userOf('GUARD', MOCK_IDS.guard),
  );
}

afterEach(() => resetTestApi());

describe('BadgeCard identity', () => {
  it('shows the visitor, host, badge number and valid-until', () => {
    renderBadge(true);
    expect(screen.getByText('Asha Verma')).toBeInTheDocument();
    expect(screen.getByText('Rohan Mehta')).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
    expect(screen.getByText('HQ-261219-0007')).toBeInTheDocument();
    expect(screen.getByText('Valid until')).toBeInTheDocument();
    expect(screen.getByText('Visitor')).toBeInTheDocument();
  });
});

describe('BadgeCard in time', () => {
  it('prints the check-in time', () => {
    renderBadge(true);
    expect(screen.getByText('In time')).toBeInTheDocument();
    expect(screen.getByText(formatTime(VISIT.checkInAt))).toBeInTheDocument();
  });
});

describe('BadgeCard signature lines', () => {
  it('prints visitor and employee signature lines by default', () => {
    renderBadge(true);
    expect(screen.getByTestId('badge-signatures')).toBeInTheDocument();
    expect(screen.getByText("Visitor's signature")).toBeInTheDocument();
    expect(screen.getByText("Employee's signature")).toBeInTheDocument();
  });

  it('leaves them out when the setting is off', () => {
    renderBadge(false);
    expect(screen.queryByTestId('badge-signatures')).toBeNull();
  });
});
