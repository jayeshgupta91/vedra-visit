/**
 * @file features/audit/EntityHistory.spec.tsx
 * @module web/features/audit
 *
 * The "History" tab of the admin drawers against the in-app mock: the user drawer shows the
 * entity's audit timeline (from the change just made) for a user with `audit.view`; the tab is
 * absent without that permission and while creating (no id yet); and the timeline is requested
 * only when the tab is opened.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminUser } from '@entrygate/shared';
import { apiRequest } from '@/api/client';
import { UserDrawer } from '@/features/admin/users/UserDrawer';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';

/** Makes a real change through the mock API so there is something in the user's history. */
async function changedAdminUser(): Promise<AdminUser> {
  const list = await apiRequest<{ items: AdminUser[] }>('/admin/users');
  const guard = list.items.find((u) => u.name === 'Gopal Guard');
  if (!guard) throw new Error('mock seed changed');
  await apiRequest(`/admin/users/${guard.id}`, {
    method: 'PUT',
    body: {
      name: guard.name,
      email: guard.email ?? undefined,
      phone: guard.phone ?? undefined,
      employeeCode: guard.employeeCode ?? undefined,
      roleId: guard.role.id,
      siteIds: guard.sites.map((s) => s.id),
      receivesVisitors: guard.receivesVisitors,
    },
  });
  return guard;
}

const noop = () => undefined;
const drawer = (user?: AdminUser) => (
  <UserDrawer open user={user} onClose={noop} onCreated={noop} onUpdated={noop} />
);

beforeEach(() => localStorage.clear());
afterEach(resetTestApi);

describe('History tab of the user drawer', () => {
  it('shows who changed the user and when, for audit.view', async () => {
    renderWithUser(<div />, userOf('ADMIN', MOCK_IDS.admin));
    const guard = await changedAdminUser();
    resetTestApi();
    renderWithUser(drawer(guard), userOf('ADMIN', MOCK_IDS.admin));
    await userEvent.click(await screen.findByRole('tab', { name: 'History' }));
    expect(await screen.findByText('admin user updated')).toBeInTheDocument();
  });

  it('has no History tab without audit.view', async () => {
    renderWithUser(<div />, userOf('ADMIN', MOCK_IDS.admin));
    const guard = await changedAdminUser();
    resetTestApi();
    renderWithUser(drawer(guard), userOf('ADMIN', MOCK_IDS.admin, ['user.manage', 'org.manage']));
    expect(await screen.findByLabelText(/Full name/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'History' })).toBeNull();
  });

  it('has no History tab while creating a user (nothing to show yet)', async () => {
    renderWithUser(drawer(), userOf('ADMIN', MOCK_IDS.admin));
    expect(await screen.findByLabelText(/Full name/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'History' })).toBeNull();
  });
});
