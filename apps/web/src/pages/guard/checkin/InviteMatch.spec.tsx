/**
 * @file pages/guard/checkin/InviteMatch.spec.tsx
 * @module web/pages/guard/checkin
 *
 * The invite found by the number typed at check-in (ADR-056): a usable invite offers "Use invite"
 * (opens the invite arrival URL the expected list uses) and hides the walk-in cards until
 * "Check in as a walk-in instead"; an invite outside its window shows when it opens and leaves
 * the walk-in path open. The lookup hook is stubbed so the test does not depend on the clock.
 */
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type ExpectedVisit,
  type VisitorLookupResponse,
} from '@entrygate/shared';
import { EMPTY_CHECKIN, type CheckInState } from './checkinFlow';
import { InviteMatch, inviteArrivalPath } from './InviteMatch';
import { MobileStep } from './steps';

let lookupData: VisitorLookupResponse | undefined;
vi.mock('@/api/visits', () => ({
  useVisitorLookup: (identifier: string | null) => ({
    data: identifier ? lookupData : undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
  useEmployees: () => ({ data: [] }),
}));
vi.mock('@/components/VisitorAvatar', () => ({
  VisitorAvatar: ({ name }: { name: string }) => <img alt={name} />,
}));

const SITE = '00000000-0000-4000-8000-0000000000b1';
const VISIT = '00000000-0000-4000-8000-000000000777';

function invite(over: Partial<ExpectedVisit> = {}): ExpectedVisit {
  return {
    visitId: VISIT,
    inviteId: '00000000-0000-4000-8000-000000000778',
    name: 'Karan Malhotra',
    mobileMasked: '98xxxxxx01',
    company: 'Infosys Ltd',
    email: null,
    state: 'INVITED',
    visitStatus: 'INVITED',
    visitorType: {
      id: '00000000-0000-4000-8000-000000000301',
      code: 'GUEST',
      name: 'Guest',
      color: '#1677ff',
    },
    host: { id: '00000000-0000-4000-8000-000000000401', name: 'Asha Rao', department: null },
    purpose: 'Quarterly business review',
    purposeItemId: null,
    note: null,
    site: { id: SITE, name: 'Head Office' },
    gate: null,
    expectedFrom: '2026-12-22T10:30:00.000Z',
    expectedTo: '2026-12-22T12:30:00.000Z',
    arrival: 'ON_TIME',
    arrivalOpensAt: '2026-12-22T08:30:00.000Z',
    arrivalClosesAt: '2026-12-22T16:30:00.000Z',
    canArrive: true,
    autoApprove: true,
    badgeNo: null,
    checkInAt: null,
    ...over,
  };
}

const repeatVisitor: NonNullable<VisitorLookupResponse['visitor']> = {
  id: '00000000-0000-4000-8000-000000000501',
  mobileMasked: '98xxxxxx01',
  identifier: { type: 'MOBILE', display: '98xxxxxx01' },
  fullName: 'Karan Malhotra',
  photoFileId: null,
  visitCount: 2,
  lastVisitAt: '2026-12-01T05:00:00.000Z',
  lastCustomData: {},
  lastVisitorTypeId: null,
  lastHost: null,
};

/** Shows where "Use invite" navigated to. */
function Where() {
  const loc = useLocation();
  return <p data-testid="where">{`${loc.pathname}${loc.search}`}</p>;
}

function Step({ inviteMode = false }: { inviteMode?: boolean }) {
  const [state, setState] = useState<CheckInState>({ ...EMPTY_CHECKIN, identifier: '9811045501' });
  return (
    <MobileStep
      state={state}
      patch={(c) => setState((s) => ({ ...s, ...c }))}
      type={undefined}
      types={[]}
      cfg={DEFAULT_VISITOR_IDENTIFIER}
      context={{ visit: { typeCode: null, siteCode: null, gateCode: null, purpose: null } }}
      onQuick={() => undefined}
      onContinue={() => undefined}
      inviteMode={inviteMode}
    />
  );
}

function renderAt(ui: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/guard/check-in']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              {ui}
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  lookupData = undefined;
});

describe('InviteMatch', () => {
  it('"Use invite" opens the invite arrival the expected list uses', async () => {
    renderAt(<InviteMatch invites={[invite()]} />);
    expect(screen.getByText('Pre-invited by Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('No approval needed: pre-invited')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use invite' }));
    expect(screen.getByTestId('where')).toHaveTextContent(inviteArrivalPath(invite()));
    expect(inviteArrivalPath(invite())).toBe(`/guard/check-in?invite=${VISIT}&site=${SITE}`);
  });

  it('an invite outside its window says when it opens and offers no button', () => {
    renderAt(<InviteMatch invites={[invite({ canArrive: false, arrival: 'TOO_EARLY' })]} />);
    expect(screen.getByText(/^Check-in opens at/)).toBeInTheDocument();
    expect(screen.getByText(/check them in as a walk-in below/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use invite' })).toBeNull();
  });
});

describe('MobileStep with an invite for the typed number', () => {
  it('puts the invite first and hides the walk-in cards until the guard chooses walk-in', async () => {
    lookupData = { visitor: repeatVisitor, watchlist: 'NONE', invites: [invite()] };
    renderAt(<Step />);
    expect(screen.getByTestId('invite-match')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Same as last time/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Check in as a walk-in instead' }));
    expect(
      screen.getByRole('button', { name: /Same as last time|Change details/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check in as a walk-in instead' })).toBeNull();
  });

  it('shows a too-early invite above the normal walk-in cards', () => {
    lookupData = {
      visitor: null,
      watchlist: 'NONE',
      invites: [invite({ canArrive: false, arrival: 'TOO_EARLY' })],
    };
    renderAt(<Step />);
    expect(screen.getByTestId('invite-match')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check in as a walk-in instead' })).toBeNull();
    expect(screen.getByText('New visitor. Tap Next to continue.')).toBeInTheDocument();
  });

  it('offers nothing while already checking in an invited person', () => {
    lookupData = { visitor: null, watchlist: 'NONE', invites: [invite()] };
    renderAt(<Step inviteMode />);
    expect(screen.queryByTestId('invite-match')).toBeNull();
  });
});
