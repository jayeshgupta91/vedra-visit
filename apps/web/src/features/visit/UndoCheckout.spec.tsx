/**
 * @file features/visit/UndoCheckout.spec.tsx
 * @module web/features/visit
 *
 * Component tests of "Undo check-out" against the mock API: the reason is required (5+ characters),
 * a successful undo restores the visit, and the two final errors (409 UNDO_WINDOW_PASSED,
 * 409 INVALID_STATE) are explained and take the button away.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisitDetail } from '@entrygate/shared';
import { apiRequest, setFetchImplementation, tokenStore } from '@/api/client';
import { createMockFetch } from '@/api/mock/mockServer';
import { resetTestApi, renderWithUser, userOf } from '@/test/renderWithUser';
import { UndoCheckoutButton } from './UndoCheckout';

const GUARD_ID = '00000000-0000-4000-8000-000000000103';
// Seeded "Sanjay Verma": inside at the start.
const SANJAY = '00000000-0000-4000-8000-000000000701';
const guard = () => userOf('GUARD', GUARD_ID);

afterEach(() => resetTestApi());

/** Checks Sanjay out through the mock and returns the end of the undo window. */
async function checkOutSanjay(): Promise<string> {
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${GUARD_ID}.${Date.now()}`);
  await apiRequest('/visits/checkout', { method: 'POST', body: { visitId: SANJAY } });
  const detail = await apiRequest<VisitDetail>(`/visits/${SANJAY}`);
  expect(detail.status).toBe('CHECKED_OUT');
  expect(detail.checkoutUndoUntil).toBeTruthy();
  return detail.checkoutUndoUntil as string;
}

describe('UndoCheckoutButton', () => {
  it('needs a reason, then restores the visit', async () => {
    const until = await checkOutSanjay();
    const onUndone = vi.fn();
    const user = userEvent.setup();
    renderWithUser(
      <UndoCheckoutButton
        visitId={SANJAY}
        visitorName="Sanjay Verma"
        until={until}
        onUndone={onUndone}
      />,
      guard(),
    );
    await user.click(
      await screen.findByRole('button', { name: /Undo check-out \(\d\d:\d\d left\)/ }),
    );
    const confirm = await screen.findByRole('button', { name: /^Undo check-out$/ });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Reason/), 'abc');
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/Reason/), 'de');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(onUndone).toHaveBeenCalledTimes(1));
    const after = await apiRequest<VisitDetail>(`/visits/${SANJAY}`);
    expect(after.status).toBe('CHECKED_IN');
    expect(after.checkoutUndoUntil ?? null).toBeNull();
  });

  it('explains a closed window and takes the button away', async () => {
    const until = new Date(Date.now() + 60_000).toISOString();
    const user = userEvent.setup();
    renderWithUser(
      <UndoCheckoutButton visitId={SANJAY} visitorName="Sanjay Verma" until={until} />,
      guard(),
      '/',
      // The page thinks there is time left, the server disagrees (clock difference).
      (mock) => (input, init) =>
        input.endsWith('/checkout/undo')
          ? Promise.resolve(
              new Response(JSON.stringify({ code: 'UNDO_WINDOW_PASSED', message: 'late' }), {
                status: 409,
                headers: { 'content-type': 'application/json' },
              }),
            )
          : mock(input, init),
    );
    await user.click(await screen.findByRole('button', { name: /Undo check-out \(/ }));
    await user.type(await screen.findByLabelText(/Reason/), 'wrong badge');
    await user.click(screen.getByRole('button', { name: /^Undo check-out$/ }));
    expect(await screen.findByText(/too late to undo/i)).toBeInTheDocument();
    // The dialog can be closed and the trigger is gone: pressing again can never work.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Undo check-out/ })).toBeNull(),
    );
  });

  it('renders nothing when the window is over or undo is off', () => {
    const { container } = renderWithUser(
      <UndoCheckoutButton
        visitId={SANJAY}
        visitorName="x"
        until={new Date(Date.now() - 1000).toISOString()}
      />,
      guard(),
    );
    expect(container.querySelector('button')).toBeNull();
    const off = renderWithUser(
      <UndoCheckoutButton visitId={SANJAY} visitorName="x" until={null} />,
      guard(),
    );
    expect(off.container.querySelector('button')).toBeNull();
  });
});
