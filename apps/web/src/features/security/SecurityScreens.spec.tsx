/**
 * @file features/security/SecurityScreens.spec.tsx
 * @module web/features/security
 *
 * Component tests of the security supervisor screens against the in-app mock API (the same
 * contract the real API serves): the Watchlist page (list, filters, add with the "mobile or ID"
 * rule, duplicate error, edit with fixed identifiers, deactivate with a mandatory reason, the
 * shared source of truth with the gate lookup) and the Edit visit drawer (extend stay for an
 * overstayer, only for visits that are editable, permission-gated).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type AuthUser, type RoleCode } from '@entrygate/shared';
import { apiRequest, setFetchImplementation, tokenStore } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { MOCK_SITES, MOCK_TENANT } from '@/api/mock/mockData';
import { createMockFetch } from '@/api/mock/mockServer';
import { AuthContext, type AuthContextValue } from '@/auth/authContext';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import WatchlistPage from '@/pages/admin/WatchlistPage';

const SECURITY_ID = '00000000-0000-4000-8000-000000000102';
const GUARD_ID = '00000000-0000-4000-8000-000000000103';
const IMRAN = '00000000-0000-4000-8000-000000000703';
const SANJAY = '00000000-0000-4000-8000-000000000701';

function userOf(roleCode: RoleCode, id: string, name: string): AuthUser {
  return {
    id,
    name,
    role: { code: roleCode, name: roleCode },
    permissions: [...DEFAULT_ROLE_PERMISSIONS[roleCode]],
    tenant: { ...MOCK_TENANT },
    sites: MOCK_SITES.map((s) => ({ ...s })),
  };
}

function renderWith(ui: React.ReactNode, user: AuthUser) {
  const value: AuthContextValue = {
    status: 'authenticated',
    user,
    login: () => Promise.reject(new Error('unused')),
    pinLogin: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
  };
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthContext value={value}>
        <MemoryRouter>{ui}</MemoryRouter>
      </AuthContext>
    </QueryClientProvider>,
  );
}

const security = () => userOf('SECURITY_ADMIN', SECURITY_ID, 'Sanjay Security');

beforeEach(() => {
  localStorage.clear();
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
});
afterEach(() => {
  tokenStore.clear();
  setFetchImplementation(null);
});

describe('Watchlist page', () => {
  beforeEach(() => tokenStore.set(`mock.${SECURITY_ID}.${Date.now()}`));

  it('lists the two seeded entries with action tags, masked ID and status', async () => {
    renderWith(<WatchlistPage />, security());
    expect(await screen.findByText('Suresh Kumar')).toBeInTheDocument();
    expect(screen.getByText('Ravi Malhotra')).toBeInTheDocument();
    expect(screen.getByText('9000000001')).toBeInTheDocument();
    expect(screen.getByText('XXXXXXXX4321')).toBeInTheDocument();
    expect(screen.getByText('Alert')).toBeInTheDocument();
    expect(screen.getByText('Block')).toBeInTheDocument();
    expect(screen.getAllByText('Active')).toHaveLength(3);
  });

  it('searches and filters on the server', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Suresh Kumar');
    await userEvent.type(
      screen.getByRole('searchbox', { name: /Search by name or mobile/ }),
      'ravi',
    );
    await waitFor(() => expect(screen.queryByText('Suresh Kumar')).toBeNull());
    expect(screen.getByText('Ravi Malhotra')).toBeInTheDocument();
  });

  it('refuses an entry with neither mobile nor ID, explaining the rule', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Suresh Kumar');
    await userEvent.click(screen.getByRole('button', { name: /Add to watchlist/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Karan Bhatia');
    await userEvent.type(screen.getByLabelText(/^Reason/), 'Threatened a guard');
    await userEvent.click(screen.getByRole('button', { name: 'Add to watchlist', hidden: false }));
    expect(await screen.findByText('Give a mobile number or an ID number.')).toBeInTheDocument();
    // The drawer hint says the ID number is stored masked.
    expect(screen.getByText(/stored masked/)).toBeInTheDocument();
  });

  it('adds a BLOCK entry and the gate lookup then refuses that mobile', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Suresh Kumar');
    await userEvent.click(
      screen.getAllByRole('button', { name: /Add to watchlist/ })[0] as HTMLElement,
    );
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Karan Bhatia');
    await userEvent.type(screen.getByLabelText(/Mobile number/), '9811122233');
    await userEvent.click(screen.getByText(/Check-in is refused/));
    await userEvent.type(screen.getByLabelText(/^Reason/), 'Threatened a guard');
    const drawer = screen.getByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add to watchlist' }));
    expect(await screen.findByText('Karan Bhatia')).toBeInTheDocument();
    // One source of truth: the guard's lookup sees the new entry.
    const lookup = await apiRequest<{ watchlist: string }>(
      '/visitors/lookup?identifier=9811122233',
    );
    expect(lookup.watchlist).toBe('BLOCK');
  });

  it('explains a duplicate on the mobile field', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Suresh Kumar');
    await userEvent.click(
      screen.getAllByRole('button', { name: /Add to watchlist/ })[0] as HTMLElement,
    );
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Suresh K');
    await userEvent.type(screen.getByLabelText(/Mobile number/), '9000000001');
    await userEvent.type(screen.getByLabelText(/^Reason/), 'Seen again today');
    const drawer = screen.getByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add to watchlist' }));
    expect(await screen.findByText(/already on the watchlist/)).toBeInTheDocument();
    // The error carries the matching entry: "View existing entry" opens it for editing.
    await userEvent.click(screen.getByRole('button', { name: 'View existing entry' }));
    expect(await screen.findByText('Edit watchlist entry')).toBeInTheDocument();
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Suresh Kumar');
  });

  it('refuses to reactivate an entry while another active one has the same mobile', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Ravi Malhotra');
    // Deactivate Ravi, add a new active entry with his mobile, then try to bring Ravi back.
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate: Ravi Malhotra' }));
    let dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Resolved for now');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(screen.queryByText('Ravi Malhotra')).toBeNull());
    await userEvent.click(
      screen.getAllByRole('button', { name: /Add to watchlist/ })[0] as HTMLElement,
    );
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Ravi M');
    await userEvent.type(screen.getByLabelText(/Mobile number/), '9000000002');
    const addDrawer = screen.getByLabelText(/Mobile number/).closest('.ant-drawer') as HTMLElement;
    await userEvent.type(within(addDrawer).getByLabelText(/^Reason/), 'Seen again');
    await userEvent.click(within(addDrawer).getByRole('button', { name: 'Add to watchlist' }));
    await screen.findByText('Ravi M');
    await waitFor(() => expect(screen.queryByLabelText(/Mobile number/)).toBeNull());
    // Show inactive entries and try to reactivate the old Ravi.
    await userEvent.click(screen.getByLabelText('Filter by status'));
    await userEvent.click(
      await screen.findByText('Inactive', { selector: '.ant-select-item-option-content' }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Reactivate: Ravi Malhotra' }));
    dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Back again');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));
    expect(await within(dialog).findByText(/cannot be reactivated/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'View existing entry' })).toBeInTheDocument();
  });

  it('edits name, action and reason but shows identifiers read-only', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Suresh Kumar');
    await waitFor(() => expect(screen.queryByLabelText(/recorded in the audit trail/)).toBeNull());
    await userEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0] as HTMLElement);
    expect(await screen.findByText(/cannot be changed. To use different ones/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Mobile number/)).toBeNull();
    const name = screen.getByLabelText(/Full name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Suresh K Kumar');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Suresh K Kumar')).toBeInTheDocument();
  });

  it('needs a reason to deactivate, then the gate stops matching the entry', async () => {
    renderWith(<WatchlistPage />, security());
    await screen.findByText('Ravi Malhotra');
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate: Ravi Malhotra' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    expect(await within(dialog).findByText(/Give a reason/)).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Matter resolved with the host');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(screen.queryByText('Ravi Malhotra')).toBeNull());
    const lookup = await apiRequest<{ watchlist: string }>(
      '/visitors/lookup?identifier=9000000002',
    );
    expect(lookup.watchlist).toBe('NONE');
  });

  it('is refused by the API for a role without watchlist.manage', async () => {
    tokenStore.set(`mock.${GUARD_ID}.${Date.now()}`);
    renderWith(<WatchlistPage />, userOf('GUARD', GUARD_ID, 'Gopal Guard'));
    expect(await screen.findByText(/do not have access|try again/i)).toBeInTheDocument();
  });
});

describe('Edit visit', () => {
  beforeEach(() => tokenStore.set(`mock.${SECURITY_ID}.${Date.now()}`));

  it('extends an overstayer by one hour so the visit is back to normal', async () => {
    renderWith(<VisitDetailDrawer visitId={IMRAN} onClose={() => undefined} />, security());
    expect(await screen.findByText('Overstaying')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /Edit visit/ }));
    await userEvent.click(await screen.findByRole('button', { name: /\+1 h/ }));
    // Nothing is sent without a reason.
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Give a reason/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Reason for the change/), 'Stock count took longer');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('The visit was updated.')).toBeInTheDocument();
    const after = await apiRequest<{ overstay: boolean; expectedOutAt: string }>(
      `/visits/${IMRAN}`,
    );
    expect(after.overstay).toBe(false);
    expect(new Date(after.expectedOutAt).getTime()).toBeGreaterThan(Date.now());
    await waitFor(() => expect(screen.queryByText('Overstaying')).toBeNull());
  });

  it('is not offered to a guard (no visit.edit)', async () => {
    tokenStore.set(`mock.${GUARD_ID}.${Date.now()}`);
    renderWith(
      <VisitDetailDrawer visitId={IMRAN} onClose={() => undefined} />,
      userOf('GUARD', GUARD_ID, 'Gopal Guard'),
    );
    expect(await screen.findByText('Imran Shaikh')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit visit/ })).toBeNull();
  });

  it('is not offered for a visit that already left', async () => {
    renderWith(
      <VisitDetailDrawer
        visitId={'00000000-0000-4000-8000-000000000704'}
        onClose={() => undefined}
      />,
      security(),
    );
    expect(await screen.findByText('Rahul Sharma')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit visit/ })).toBeNull();
  });

  it('shows the extend-stay section only for a visitor who is inside', async () => {
    renderWith(<VisitDetailDrawer visitId={SANJAY} onClose={() => undefined} />, security());
    await userEvent.click(await screen.findByRole('button', { name: /Edit visit/ }));
    expect(await screen.findByText('Extend stay')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+30 min/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+2 h/ })).toBeInTheDocument();
  });
});
