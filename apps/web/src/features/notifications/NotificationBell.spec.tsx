/**
 * @file features/notifications/NotificationBell.spec.tsx
 * @module web/features/notifications
 *
 * Component tests of the bell and the inbox against the in-app mock API: the unread count on the
 * bell, opening the inbox, tapping an item (marks it read and opens its screen), "Mark all read",
 * and the app badge following the unread count.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetTestApi, renderWithUser, userOf } from '@/test/renderWithUser';
import { NotificationBell } from './NotificationBell';

const HOST_ID = '00000000-0000-4000-8000-000000000201';
const host = () => userOf('HOST', HOST_ID);

// The bell's effects and inbox are lazy-loaded (React.lazy, two levels). Their first import
// transforms antd's Drawer (and more) and can outlast findBy's 10 s wait when the machine is busy, as
// FirstRunTour.spec.tsx did (2026-12-22). Load both once up front, so the tests measure the bell.
beforeAll(async () => {
  await Promise.all([import('./BellEffects'), import('./NotificationInbox')]);
}, 60_000);
afterEach(() => resetTestApi());

describe('NotificationBell', () => {
  it('shows the unread count and keeps the app badge in step with it', async () => {
    const setAppBadge = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: setAppBadge });
    renderWithUser(<NotificationBell />, host());
    expect(
      await screen.findByRole('button', { name: 'Notifications, 1 unread' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(1));
    Reflect.deleteProperty(navigator, 'setAppBadge');
  });

  it('opens the inbox, marks an item read and opens its screen', async () => {
    const user = userEvent.setup();
    renderWithUser(<NotificationBell />, host());
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    // The mock renders the server's text; the unread item is announced as such.
    const item = await screen.findByRole('button', { name: /Unread: Visitor waiting/ });
    await user.click(item);
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/host/approvals'),
    );
    // The count dropped: the bell is back to its plain name.
    expect(await screen.findByRole('button', { name: 'Notifications' })).toBeInTheDocument();
  });

  it('marks everything read in one tap', async () => {
    const user = userEvent.setup();
    renderWithUser(<NotificationBell />, host());
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const all = await screen.findByRole('button', { name: /Mark all read/ });
    await waitFor(() => expect(all).toBeEnabled());
    await user.click(all);
    await waitFor(() => expect(all).toBeDisabled());
  });
});
