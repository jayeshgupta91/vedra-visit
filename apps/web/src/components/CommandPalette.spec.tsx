/**
 * @file components/CommandPalette.spec.tsx
 * @module web/components
 *
 * The Ctrl+K palette against the in-app mock: every navigation destination of every area the user
 * may open is searchable; typing 2+ letters also searches visits (opens the visit drawer) and
 * people (opens Users pre-filtered); Enter on a screen navigates; entries and searches
 * the user has no permission for are absent.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_NAV } from '@/layouts/navConfigAdmin';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { CommandPalette } from './CommandPalette';

const palette = (onClose = vi.fn()) => <CommandPalette open onClose={onClose} items={ADMIN_NAV} />;

beforeEach(() => localStorage.clear());
afterEach(resetTestApi);

describe('CommandPalette', () => {
  it('lists screens of every area the user may open, tagged with the area', async () => {
    renderWithUser(palette(), userOf('ADMIN', MOCK_IDS.admin));
    const list = await screen.findByRole('listbox');
    expect(within(list).getByText('Config Studio')).toBeInTheDocument();
    // Gate and auditor screens are reachable from the admin palette too.
    expect(within(list).getAllByText('Inside now').length).toBeGreaterThan(0);
    expect(within(list).getByText('Visit timeline')).toBeInTheDocument();
  });

  it('offers the host screens only to an admin who receives visitors (same rule as Switch screen)', async () => {
    const admin = userOf('ADMIN', MOCK_IDS.admin);
    const { unmount } = renderWithUser(palette(), { ...admin, employeeId: undefined });
    const list = await screen.findByRole('listbox');
    expect(within(list).queryByText('My visitors')).toBeNull();
    unmount();

    renderWithUser(palette(), { ...admin, employeeId: 'emp-admin' });
    expect(within(await screen.findByRole('listbox')).getByText('My visitors')).toBeInTheDocument();
  });

  it('filters screens and opens one with Enter (keyboard only)', async () => {
    renderWithUser(palette(), userOf('ADMIN', MOCK_IDS.admin));
    const input = await screen.findByRole('combobox');
    await userEvent.type(input, 'config');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/config');
  });

  it('searches visits from two letters and opens the visit drawer', async () => {
    renderWithUser(palette(), userOf('ADMIN', MOCK_IDS.admin));
    await userEvent.type(await screen.findByRole('combobox'), 'Arun');
    const option = await screen.findByRole('option', { name: /Arun Nair/ });
    expect(screen.getByText('Visits')).toBeInTheDocument();
    await userEvent.click(option);
    // The drawer shows the visit's detail tabs.
    expect(await screen.findByRole('tab', { name: 'Audit timeline' })).toBeInTheDocument();
  });

  it('finds people and opens Users with the search filled in', async () => {
    renderWithUser(palette(), userOf('ADMIN', MOCK_IDS.admin));
    await userEvent.type(await screen.findByRole('combobox'), 'Gopal');
    await userEvent.click(await screen.findByRole('option', { name: /Gopal Guard/ }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/admin/users?q=Gopal'),
    );
  });

  it('does not search visits or people without permission', async () => {
    renderWithUser(palette(), userOf('AUDITOR', MOCK_IDS.auditor));
    await userEvent.type(await screen.findByRole('combobox'), 'Arun');
    await waitFor(() => expect(screen.getByText('Nothing matches that')).toBeInTheDocument());
    expect(screen.queryByText('Visits')).toBeNull();
    expect(screen.queryByText('People')).toBeNull();
  });

  it('asks for two letters before searching the server', async () => {
    renderWithUser(palette(), userOf('ADMIN', MOCK_IDS.admin));
    await userEvent.type(await screen.findByRole('combobox'), 'A');
    expect(screen.getByText(/Type 2 or more letters/)).toBeInTheDocument();
  });
});
