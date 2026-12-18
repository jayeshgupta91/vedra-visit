/**
 * @file features/admin/users/UsersScreens.spec.tsx
 * @module web/features/admin/users
 *
 * Component tests of the Users screen (ADR-041: one list for everybody who signs in) against the
 * in-app mock API (the same contract the real API serves): list rendering (card layout, which is
 * what jsdom's no-width viewport gets), filters, the Add user form (sign-in rule, "Receives
 * visitors" fields, HOST role forced on, generated password shown once), self-row protection, the
 * password dialog and deactivation.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type AuthUser, type RoleCode } from '@entrygate/shared';
import { createQueryClient } from '@/api/queryClient';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { MOCK_SITES, MOCK_TENANT } from '@/api/mock/mockData';
import { createMockFetch } from '@/api/mock/mockServer';
import { AuthContext, type AuthContextValue } from '@/auth/authContext';
import UsersPage from '@/pages/admin/UsersPage';
import { setMobileViewport } from '@/test/viewport';

const ADMIN_ID = '00000000-0000-4000-8000-000000000101';

function admin(roleCode: RoleCode = 'ADMIN'): AuthUser {
  return {
    id: ADMIN_ID,
    name: 'Asha Admin',
    role: { code: roleCode, name: 'Administrator' },
    permissions: [...DEFAULT_ROLE_PERMISSIONS[roleCode]],
    tenant: { ...MOCK_TENANT },
    sites: MOCK_SITES.map((s) => ({ ...s })),
  };
}

function renderPage(user: AuthUser = admin()) {
  const value: AuthContextValue = {
    status: 'authenticated',
    user,
    login: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
  };
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthContext value={value}>
        <MemoryRouter>
          <UsersPage />
        </MemoryRouter>
      </AuthContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  // These tests drive the phone layout (one card per person).
  setMobileViewport(true);
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${ADMIN_ID}.${Date.now()}`);
});

afterEach(() => {
  setMobileViewport(false);
  tokenStore.clear();
  setFetchImplementation(null);
});

/**
 * Picks an option of an antd Select by its visible text. antd renders each option twice (a hidden
 * accessibility list and the clickable one), so the clickable `.ant-select-item-option-content`
 * element is used; the options may still be loading when the drawer opens, hence the retry.
 */
async function choose(label: RegExp | string, option: string) {
  await userEvent.click(screen.getByLabelText(label));
  await userEvent.click(
    await screen.findByText(option, { selector: '.ant-select-item-option-content' }),
  );
}

const cardOf = (name: string) => screen.getByText(name).closest('.ant-card') as HTMLElement;

describe('Users list', () => {
  it('lists logins, hosts and the director in one list with role, status and your own row', async () => {
    renderPage();
    expect(await screen.findByText('Gopal Guard')).toBeInTheDocument();
    for (const name of [
      'Asha Admin',
      'Sanjay Security',
      'Anita Auditor',
      'Demo Director',
      'Asha Rao',
      'Vikram Singh',
      'Neha Kapoor',
    ]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.getByText('admin@demo.local')).toBeInTheDocument();
    // Email and mobile are the sign-in identifiers; the employee code is only a small detail.
    expect(screen.getByText('9820011010')).toBeInTheDocument();
    expect(screen.getByText('E003')).toBeInTheDocument();
    expect(screen.queryByText(/User ID/)).toBeNull();
    expect(screen.getAllByText('Active')).toHaveLength(10);
    // Five hosts and the director receive visitors.
    expect(screen.getAllByText('Receives visitors')).toHaveLength(6);
    expect(screen.getByText('You')).toBeInTheDocument();
    // The old tabs are gone: there is no PIN anywhere.
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText(/PIN/)).toBeNull();
  });

  it('disables Deactivate on your own row with a reason, but not on others', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    const own = screen.getAllByRole('button', {
      name: /Deactivate: You cannot deactivate your own/,
    });
    expect(own).toHaveLength(1);
    expect(own[0]).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Deactivate' })).toHaveLength(9);
  });

  it('filters by search text on the server', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.type(screen.getByRole('searchbox', { name: /Search by name/ }), 'auditor');
    await waitFor(() => expect(screen.queryByText('Gopal Guard')).toBeNull());
    expect(screen.getByText('Anita Auditor')).toBeInTheDocument();
  });

  it('filters by "receives visitors"', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await choose('Receives visitors', 'Does not receive visitors');
    await waitFor(() => expect(screen.queryByText('Asha Rao')).toBeNull());
    expect(screen.getByText('Gopal Guard')).toBeInTheDocument();
    expect(screen.queryByText('Demo Director')).toBeNull();
  });
});

describe('Add and edit user', () => {
  it('refuses a user with neither an email nor a mobile number, and says so next to the email', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Meera Iyer');
    await choose(/^Role/, 'Guard');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    expect(
      await screen.findByText(/Give an email or a mobile number so the user can log in/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Meera Iyer')).toBeNull();
  });

  it('creates a user with a generated password and shows it once', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Meera Iyer');
    await userEvent.type(screen.getByLabelText(/^Email/), 'meera@demo.local');
    await choose(/^Role/, 'Guard');
    expect(screen.getByText(/Without a password the user cannot log in yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Generate strong password/ }));
    // The policy checklist ticks while the generated value satisfies it.
    const rules = screen.getByRole('list', { name: 'Rules' });
    expect(within(rules).getAllByRole('img', { name: 'Done' })).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));

    const sheet = (await screen.findByText(/Meera Iyer is ready to log in/)).closest(
      '[role=dialog]',
    ) as HTMLElement;
    expect(within(sheet).getByText('meera@demo.local')).toBeInTheDocument();
    expect(within(sheet).getByText(/not shown again/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Meera Iyer')).toBeInTheDocument();
  });

  it('creates a user with a mobile number only: the list says no password and offers Set password', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Nila Rao');
    expect(screen.queryByLabelText(/User ID/)).toBeNull();
    await userEvent.type(screen.getByLabelText(/^Mobile number/), '+91 98200 11099');
    await choose(/^Role/, 'Guard');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    const card = (await screen.findByText('Nila Rao')).closest('.ant-card') as HTMLElement;
    // The shared schema normalises the mobile number to 10 digits.
    expect(within(card).getByText('9820011099')).toBeInTheDocument();
    expect(within(card).getByText('No password')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Set password' })).toBeEnabled();
  });

  it('shows the server answer PHONE_TAKEN next to the mobile field', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Copy Cat');
    await userEvent.type(screen.getByLabelText(/^Mobile number/), '98200 11001');
    await choose(/^Role/, 'Guard');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    expect(
      await screen.findByText(/Another user already uses this mobile number/),
    ).toBeInTheDocument();
  });

  it('disables Set password for a user with neither an email nor a mobile number', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Walk In Host');
    await choose(/^Role/, 'Host');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    const card = (await screen.findByText('Walk In Host')).closest('.ant-card') as HTMLElement;
    expect(within(card).getByText('Cannot sign in')).toBeInTheDocument();
    expect(
      within(card).getByRole('button', { name: /Set password: Add an email or a mobile number/ }),
    ).toBeDisabled();
  });

  it('shows home site, department, manager and an optional employee code when "Receives visitors" is on', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    expect(screen.queryByLabelText(/^Department/)).toBeNull();
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Karan Joshi');
    await userEvent.type(screen.getByLabelText(/^Email/), 'karan@demo.local');
    await choose(/^Role/, 'Administrator');
    await userEvent.click(screen.getByRole('switch', { name: /Receives visitors/ }));
    expect(screen.getByLabelText(/^Home site/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Department/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Manager/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Employee code/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Employee code/), 'k100');
    await userEvent.type(screen.getByLabelText(/^Department/), 'QA');
    await choose(/^Manager/, 'Asha Rao (E001)');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    const card = (await screen.findByText('Karan Joshi')).closest('.ant-card') as HTMLElement;
    expect(within(card).getByText('Receives visitors')).toBeInTheDocument();
    expect(within(card).getByText('K100')).toBeInTheDocument();
  });

  it('forces "Receives visitors" on, disabled, for the Host role', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await screen.findByLabelText(/Full name/);
    await choose(/^Role/, 'Host');
    const toggle = screen.getByRole('switch', { name: /Receives visitors/ });
    expect(toggle).toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.getByText(/The Host role always receives visitors/)).toBeInTheDocument();
  });

  it('warns when a host has a role that cannot approve visitors', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await screen.findByLabelText(/Full name/);
    await choose(/^Role/, 'Guard');
    await userEvent.click(screen.getByRole('switch', { name: /Receives visitors/ }));
    expect(await screen.findByText(/This role cannot approve visitors/)).toBeInTheDocument();
  });

  it('shows the server answer EMAIL_TAKEN next to the email field', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Another Admin');
    await userEvent.type(screen.getByLabelText(/^Email/), 'admin@demo.local');
    await choose(/^Role/, 'Administrator');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    expect(await screen.findByText(/Another user already uses this email/)).toBeInTheDocument();
  });

  it('opens a host with its details and locks the role of your own account', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(within(cardOf('Vikram Singh')).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByLabelText(/^Department/)).toHaveValue('Engineering');
    expect(screen.getByRole('switch', { name: /Receives visitors/ })).toBeDisabled();
    // Editing offers no password field: that has its own dialog.
    expect(screen.queryByRole('button', { name: /Generate strong password/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await userEvent.click(within(cardOf('Asha Admin')).getByRole('button', { name: 'Edit' }));
    await screen.findByLabelText(/Full name/);
    expect(screen.getByLabelText(/^Role/)).toBeDisabled();
  });
});

describe('Password and status', () => {
  it('resets a password: policy first, then shows the new password once', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(
      within(cardOf('Sanjay Security')).getByRole('button', { name: 'Reset password' }),
    );
    const dialog = (await screen.findByText(/Reset password for Sanjay Security/)).closest(
      '[role=dialog]',
    ) as HTMLElement;
    const save = within(dialog).getByRole('button', { name: 'Save password' });
    expect(save).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText(/New password/), 'Fresh#Pass2026');
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(await screen.findByTestId('revealed-secret')).toHaveTextContent('Fresh#Pass2026');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    // Closing the dialog discards the secret from the page.
    await waitFor(() => expect(screen.queryByText('Fresh#Pass2026')).toBeNull());
  });

  it('deactivates another user after a confirmation', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    const row = cardOf('Anita Auditor');
    await userEvent.click(within(row).getByRole('button', { name: 'Deactivate' }));
    const popover = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.ant-popover');
      if (!el) throw new Error('no popover yet');
      return el;
    });
    expect(within(popover).getByText(/cannot log in/)).toBeInTheDocument();
    await userEvent.click(within(popover).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(within(row).getByText('Inactive')).toBeInTheDocument());
    expect(await screen.findByText(/Anita Auditor was deactivated/)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('shows an Import users button that opens the wizard', async () => {
    renderPage();
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Import users/ }));
    expect(await screen.findByText('Import users from a CSV file')).toBeInTheDocument();
  });
});
