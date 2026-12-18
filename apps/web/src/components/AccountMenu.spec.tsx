/**
 * @file components/AccountMenu.spec.tsx
 * @module web/components
 *
 * Tests of the admin / host account menu: initials and role on the trigger, the dropdown with
 * "Switch screen" only for a user who may open several areas (a director: admin + host + gate),
 * choosing a screen navigates, and a single-area user (host) gets no switcher.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_IDS, resetTestApi, renderWithUser, userOf } from '@/test/renderWithUser';
import { AccountMenu, initialsOf } from './AccountMenu';

afterEach(() => resetTestApi());

describe('initialsOf', () => {
  it('uses the first and last name', () => {
    expect(initialsOf('Demo Director')).toBe('DD');
    expect(initialsOf('Asha')).toBe('A');
    expect(initialsOf('  ')).toBe('?');
  });
});

describe('AccountMenu', () => {
  it('lists switch screen, preferences and log out for a user with several areas', async () => {
    const user = userEvent.setup();
    const director = {
      ...userOf('ADMIN', MOCK_IDS.director),
      employeeId: '00000000-0000-4000-8000-000000000201',
    };
    renderWithUser(<AccountMenu />, director);
    await user.click(screen.getByRole('button', { name: /^Account menu/ }));
    expect(await screen.findByText('Switch screen')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Administration/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Host/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Display and language/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Log out/ })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /Host/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/host');
  });

  it('has no screen switcher for a host', async () => {
    const user = userEvent.setup();
    renderWithUser(<AccountMenu />, userOf('HOST', '00000000-0000-4000-8000-000000000201'));
    await user.click(screen.getByRole('button', { name: /^Account menu/ }));
    expect(await screen.findByRole('menuitem', { name: /Log out/ })).toBeInTheDocument();
    expect(screen.queryByText('Switch screen')).toBeNull();
  });
});
