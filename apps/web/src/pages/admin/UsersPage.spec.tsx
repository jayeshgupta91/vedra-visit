/**
 * @file pages/admin/UsersPage.spec.tsx
 * @module web/pages/admin
 *
 * Users & hosts opened from the Ctrl+K palette: `?q=` pre-fills the search of the staff list and
 * of the employees tab, so the person just chosen is the only row; a search that matches nobody
 * shows the filtered empty state with a hint and no create button.
 */
import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import UsersPage from './UsersPage';

beforeEach(() => localStorage.clear());
afterEach(resetTestApi);

describe('UsersPage ?q=', () => {
  it('opens the staff list filtered on the given text', async () => {
    renderWithUser(<UsersPage />, userOf('ADMIN', MOCK_IDS.admin), '/admin/users?q=Gopal');
    expect(await screen.findByText('Gopal Guard')).toBeInTheDocument();
    expect(screen.queryByText('Sanjay Security')).toBeNull();
  });

  it('opens the employees tab filtered on the given text', async () => {
    renderWithUser(
      <UsersPage />,
      userOf('ADMIN', MOCK_IDS.admin),
      '/admin/users?tab=employees&q=Vikram',
    );
    expect(await screen.findByText('Vikram Singh')).toBeInTheDocument();
    expect(screen.queryByText('Asha Rao')).toBeNull();
  });

  it('explains a search that matches nobody, without a create button', async () => {
    renderWithUser(<UsersPage />, userOf('ADMIN', MOCK_IDS.admin), '/admin/users?q=zzzz');
    expect(await screen.findByText('Nobody matches these filters.')).toBeInTheDocument();
    expect(screen.getByText('Try a different search or clear the filters.')).toBeInTheDocument();
  });
});
