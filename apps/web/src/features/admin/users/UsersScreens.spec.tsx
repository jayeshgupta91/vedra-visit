/**
 * @file features/admin/users/UsersScreens.spec.tsx
 * @module web/features/admin/users
 *
 * Component tests of the Users & hosts screen against the in-app mock API (the same contract the
 * real API serves): list rendering (card layout, which is what jsdom's no-width viewport gets),
 * the Add user form (login-method rule, generated password shown once), self-row protection,
 * the reset-password dialog, the Employees tab (Can log in, deactivate with confirm) and the
 * tab being hidden without `org.manage`.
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
import { EmployeesTab } from './EmployeesTab';
import { StaffTab } from './StaffTab';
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

function renderWith(ui: React.ReactNode, user: AuthUser = admin()) {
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

beforeEach(() => {
  // These tests drive the phone layout (one card per person), the same one the old breakpoint
  // hook gave in jsdom.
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

describe('Staff logins tab', () => {
  it('lists the demo staff with role, status and last login, and marks your own row', async () => {
    renderWith(<StaffTab />);
    expect(await screen.findByText('Gopal Guard')).toBeInTheDocument();
    for (const name of ['Asha Admin', 'Sanjay Security', 'Anita Auditor']) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.getByText('admin@demo.local')).toBeInTheDocument();
    expect(screen.getByText('G001')).toBeInTheDocument();
    expect(screen.getAllByText('Active')).toHaveLength(4);
    expect(screen.getByText('You')).toBeInTheDocument();
  });

  it('disables Deactivate on your own row with a reason, but not on others', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const own = screen.getAllByRole('button', {
      name: /Deactivate: You cannot deactivate your own/,
    });
    expect(own).toHaveLength(1);
    expect(own[0]).toBeDisabled();
    // The other three rows can be deactivated.
    expect(screen.getAllByRole('button', { name: 'Deactivate' })).toHaveLength(3);
  });

  it('filters by search text on the server', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    await userEvent.type(screen.getByRole('searchbox', { name: /Search by name/ }), 'auditor');
    await waitFor(() => expect(screen.queryByText('Gopal Guard')).toBeNull());
    expect(screen.getByText('Anita Auditor')).toBeInTheDocument();
  });

  it('refuses a user with no login method and explains it next to the password', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Meera Iyer');
    await choose(/^Role/, 'Guard');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    expect(
      await screen.findByText(/Give email and password, or employee code and PIN/),
    ).toBeInTheDocument();
    // Nothing was created.
    expect(screen.queryByText('Meera Iyer')).toBeNull();
  });

  it('creates a user with a generated password and shows it once', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Meera Iyer');
    await userEvent.type(screen.getByLabelText(/^Email/), 'meera@demo.local');
    await choose(/^Role/, 'Guard');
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

  it('shows the server answer EMAIL_TAKEN next to the email field', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    await userEvent.click(screen.getByRole('button', { name: /Add user/ }));
    await userEvent.type(await screen.findByLabelText(/Full name/), 'Another Admin');
    await userEvent.type(screen.getByLabelText(/^Email/), 'admin@demo.local');
    await choose(/^Role/, 'Administrator');
    await userEvent.type(screen.getByLabelText(/^Password/), 'Strong#Pass12');
    await userEvent.click(screen.getByRole('button', { name: /Create user/ }));
    expect(await screen.findByText(/Another user already uses this email/)).toBeInTheDocument();
  });

  it('locks the role of your own account in the edit drawer', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const row = screen.getByText('Asha Admin').closest('.ant-card') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    await screen.findByLabelText(/Full name/);
    expect(screen.getByLabelText(/^Role/)).toBeDisabled();
    // No password or PIN section when editing: secrets have their own dialogs.
    expect(screen.queryByRole('button', { name: /Generate strong password/ })).toBeNull();
  });

  it('warns before clearing the email or code, and the server refuses a user with no login left', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const row = screen.getByText('Sanjay Security').closest('.ant-card') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    expect(screen.queryByText(/also removes the password login/)).toBeNull();
    await userEvent.clear(await screen.findByLabelText(/^Email/));
    expect(await screen.findByText(/also removes the password login/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Give at least one way to log in/)).toBeInTheDocument();
  });

  it('resets a password: policy first, then shows the new password once', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const row = screen.getByText('Sanjay Security').closest('.ant-card') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Reset password' }));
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

  it('only offers Set PIN to users that have an employee code', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const guard = screen.getByText('Gopal Guard').closest('.ant-card') as HTMLElement;
    expect(within(guard).getByRole('button', { name: 'Set PIN' })).toBeEnabled();
    const auditor = screen.getByText('Anita Auditor').closest('.ant-card') as HTMLElement;
    expect(
      within(auditor).getByRole('button', { name: /Set PIN: Add an employee code/ }),
    ).toBeDisabled();
  });

  it('deactivates another user after a confirmation', async () => {
    renderWith(<StaffTab />);
    await screen.findByText('Gopal Guard');
    const row = screen.getByText('Anita Auditor').closest('.ant-card') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Deactivate' }));
    const popover = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.ant-popover');
      if (!el) throw new Error('no popover yet');
      return el;
    });
    expect(within(popover).getByText(/cannot log in until you reactivate/)).toBeInTheDocument();
    await userEvent.click(within(popover).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(within(row).getByText('Inactive')).toBeInTheDocument());
    expect(await screen.findByText(/Anita Auditor was deactivated/)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });
});

describe('Employees tab', () => {
  it('lists hosts E001 to E005 with department, site and Can log in', async () => {
    renderWith(<EmployeesTab />);
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    for (const [name, dept] of [
      ['Vikram Singh', 'Engineering'],
      ['Priya Nair', 'Finance'],
      ['Rahul Mehta', 'HR'],
      ['Neha Kapoor', 'Sales'],
    ] as const) {
      const card = screen.getByText(name).closest('.ant-card') as HTMLElement;
      expect(within(card).getByText(new RegExp(dept))).toBeInTheDocument();
      expect(within(card).getByText(/Head Office/)).toBeInTheDocument();
    }
    expect(
      screen.getByText(/Deactivated employees disappear from the guard host list/),
    ).toBeInTheDocument();
  });

  it('adds an employee with a PIN login and shows it as able to log in', async () => {
    renderWith(<EmployeesTab />);
    await screen.findByText('Asha Rao');
    await userEvent.click(screen.getByRole('button', { name: /Add employee/ }));
    await userEvent.type(await screen.findByLabelText(/^Employee code/), 't900');
    await userEvent.type(screen.getByLabelText(/Full name/), 'Demo Test Host');
    await userEvent.type(screen.getByLabelText(/Department/), 'QA');
    await userEvent.type(screen.getByLabelText(/Give PIN login/), '4821');
    // The only site is chosen for the admin.
    await userEvent.click(screen.getByRole('button', { name: /Create employee/ }));
    const card = (await screen.findByText('Demo Test Host')).closest('.ant-card') as HTMLElement;
    expect(within(card).getByText('T900')).toBeInTheDocument();
    expect(within(card).getByText('Yes')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Reset PIN' })).toBeInTheDocument();
  });

  it('makes the code read-only when editing', async () => {
    renderWith(<EmployeesTab />);
    const card = (await screen.findByText('Asha Rao')).closest('.ant-card') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByLabelText(/^Employee code/)).toBeDisabled();
    expect(screen.queryByLabelText(/Give PIN login/)).toBeNull();
  });

  it('rejects a duplicate code from the server on the code field', async () => {
    renderWith(<EmployeesTab />);
    await screen.findByText('Asha Rao');
    await userEvent.click(screen.getByRole('button', { name: /Add employee/ }));
    await userEvent.type(await screen.findByLabelText(/^Employee code/), 'E003');
    await userEvent.type(screen.getByLabelText(/Full name/), 'Second Priya');
    await userEvent.click(screen.getByRole('button', { name: /Create employee/ }));
    expect(
      await screen.findByText(/Another person already uses this employee code/),
    ).toBeInTheDocument();
  });
});

describe('Users page', () => {
  it('hides the Employees tab without org.manage', async () => {
    renderWith(<UsersPage />, {
      ...admin(),
      permissions: ['user.manage'],
    });
    expect(await screen.findByRole('tab', { name: 'Staff logins' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Employees/ })).toBeNull();
  });

  it('shows both tabs with org.manage', async () => {
    renderWith(<UsersPage />);
    expect(await screen.findByRole('tab', { name: 'Staff logins' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Employees \(hosts\)/ })).toBeInTheDocument();
  });
});
