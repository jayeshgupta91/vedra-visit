/**
 * @file features/ring/PendingCard.spec.tsx
 * @module web/features/ring
 *
 * A decision that does not reach the server says so on the card, and typed rejection remarks
 * count as unsaved work.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { VisitSummary } from '@entrygate/shared';
import { useAnyFormInProgress } from '@/pwa/busy';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { PendingCard } from './PendingCard';

const visit: VisitSummary = {
  id: 'v1',
  badgeNo: null,
  qrToken: null,
  status: 'PENDING_APPROVAL',
  visitor: { id: 'p1', fullName: 'Asha Verma', mobileMasked: '98xxxxxx21', photoFileId: null },
  visitorType: { id: 't1', code: 'VISITOR', name: 'Visitor', color: '#1d4ed8' },
  host: { id: 'h1', name: 'Rohan Mehta', department: null },
  purpose: 'Meeting',
  gateIn: null,
  gateOut: null,
  createdAt: '2026-12-10T09:00:00.000Z',
  checkInAt: null,
  checkOutAt: null,
  expectedOutAt: null,
  overstay: false,
  approvalRequestedAt: null,
};

afterEach(resetTestApi);

function Probe() {
  return <output data-testid="busy">{useAnyFormInProgress() ? 'busy' : 'idle'}</output>;
}

/** The card, with every decision failing to reach the server. */
function renderCard() {
  renderWithUser(
    <>
      <PendingCard visit={visit} actions />
      <Probe />
    </>,
    userOf('ADMIN', MOCK_IDS.admin),
    '/',
    (mock) => (input, init) =>
      input.includes('/decision') ? Promise.reject(new TypeError('down')) : mock(input, init),
  );
}

describe('PendingCard decision', () => {
  it('shows an error when approving fails', async () => {
    renderCard();
    await userEvent.click(await screen.findByRole('button', { name: /Approve/ }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('treats typed rejection remarks as unsaved work', async () => {
    renderCard();
    await userEvent.click(await screen.findByRole('button', { name: /Reject/ }));
    expect(screen.getByTestId('busy')).toHaveTextContent('idle');
    await userEvent.type(screen.getByRole('textbox'), 'Not expected');
    expect(screen.getByTestId('busy')).toHaveTextContent('busy');
  });
});
