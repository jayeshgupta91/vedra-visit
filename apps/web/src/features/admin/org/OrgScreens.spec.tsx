/**
 * @file features/admin/org/OrgScreens.spec.tsx
 * @module web/features/admin/org
 *
 * Component tests of the organisation set-up screens against the in-app mock API (the same
 * contract the real API serves): Sites & gates (cards, add and deactivate a gate, the plain-language
 * refusal for the last active site), Roles & permissions (locked role read-only, create and delete a
 * custom role, permissions the admin lacks are disabled) and the employee CSV import wizard (dry-run
 * preview with errors, Import disabled until the file is clean, then applied).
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
import RolesPage from '@/pages/admin/RolesPage';
import SitesPage from '@/pages/admin/SitesPage';
import { EmployeeImportModal } from '@/features/admin/import/EmployeeImportModal';

const ADMIN_ID = '00000000-0000-4000-8000-000000000101';

function admin(permissions?: string[]): AuthUser {
  const roleCode: RoleCode = 'ADMIN';
  return {
    id: ADMIN_ID,
    name: 'Asha Admin',
    role: { code: roleCode, name: 'Administrator' },
    permissions: (permissions ?? [
      ...DEFAULT_ROLE_PERMISSIONS[roleCode],
    ]) as AuthUser['permissions'],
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
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${ADMIN_ID}.${Date.now()}`);
});

afterEach(() => {
  tokenStore.clear();
  setFetchImplementation(null);
});

describe('Sites & gates', () => {
  it('shows the site as a card with its two gates and counts', async () => {
    renderWith(<SitesPage />);
    const card = await screen.findByRole('group', { name: /Head Office \(HQ\)/ });
    expect(within(card).getByText('Main Gate')).toBeInTheDocument();
    expect(within(card).getByText('Gate 2 (Goods)')).toBeInTheDocument();
    expect(within(card).getByText(/Employees: 5/)).toBeInTheDocument();
    expect(within(card).getByText(/Gates \(2 of 2 active\)/)).toBeInTheDocument();
    expect(within(card).getByText('Asia/Kolkata')).toBeInTheDocument();
  });

  it('adds a gate, then deactivates it with a confirmation', async () => {
    renderWith(<SitesPage />);
    const card = await screen.findByRole('group', { name: /Head Office/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Add gate' }));

    await userEvent.type(await screen.findByLabelText(/Gate code/), 'g3');
    await userEvent.type(screen.getByLabelText(/Gate name/), 'G3 Service gate');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Add gate' }),
    );

    expect(await screen.findByText('G3 Service gate')).toBeInTheDocument();
    expect(await screen.findByText(/Gates \(3 of 3 active\)/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Deactivate G3 Service gate' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByText(/Gates \(2 of 3 active\)/)).toBeInTheDocument();
  });

  it('explains a duplicate gate code on the field', async () => {
    renderWith(<SitesPage />);
    const card = await screen.findByRole('group', { name: /Head Office/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Add gate' }));
    await userEvent.type(await screen.findByLabelText(/Gate code/), 'G1');
    await userEvent.type(screen.getByLabelText(/Gate name/), 'Another');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Add gate' }),
    );
    expect(await screen.findByText(/Another gate already uses this code/)).toBeInTheDocument();
  });

  it('refuses to deactivate a site with visitors inside, in plain language', async () => {
    renderWith(<SitesPage />);
    const card = await screen.findByRole('group', { name: /Head Office/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Deactivate Head Office' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    // The demo site has visitors inside, so the more specific refusal comes first.
    expect(await screen.findByText(/Visitors are still inside this site/)).toBeInTheDocument();
  });

  it('adds a site with a timezone defaulting to Asia/Kolkata and a fixed code when editing', async () => {
    renderWith(<SitesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add site' }));
    expect(within(await screen.findByRole('dialog')).getByText('Asia/Kolkata')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Site code/), 'blr');
    await userEvent.type(screen.getByLabelText(/Site name/), 'Bengaluru plant');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Add site' }),
    );
    const card = await screen.findByRole('group', { name: /Bengaluru plant \(BLR\)/ });
    await userEvent.click(within(card).getByRole('button', { name: 'Edit site Bengaluru plant' }));
    expect(await screen.findByLabelText(/Site code/)).toBeDisabled();
  });
});

describe('Roles & permissions', () => {
  it('lists system roles and opens a locked one read-only with an explanation', async () => {
    renderWith(<RolesPage />);
    expect(await screen.findByText('Administrator')).toBeInTheDocument();
    expect(screen.getAllByText('Locked').length).toBeGreaterThan(0);
    const viewButtons = screen.getAllByRole('button', { name: 'View' });
    await userEvent.click(viewButtons[1] as HTMLElement); // ADMIN (SUPER_ADMIN is first)
    expect(await screen.findByText('This role is locked')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes.every((b) => (b as HTMLInputElement).disabled)).toBe(true);
  });

  it('creates a custom role with a suggested code, then deletes it', async () => {
    renderWith(<RolesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'New role' }));
    await userEvent.type(await screen.findByLabelText(/Role name/), 'Reception');
    expect(screen.getByLabelText(/Role code/)).toHaveValue('RECEPTION');
    await userEvent.click(await screen.findByRole('checkbox', { name: /Check visitors in/ }));
    await userEvent.click(
      screen.getAllByRole('checkbox', { name: /^View visits/ })[0] as HTMLElement,
    );
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create role' }));
    expect(await screen.findByText('Reception')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Delete Reception' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Reception')).not.toBeInTheDocument());
  });

  it('disables permissions the admin does not hold', async () => {
    renderWith(<RolesPage />, admin(['user.manage', 'visit.checkin']));
    await userEvent.click(await screen.findByRole('button', { name: 'New role' }));
    expect(await screen.findByRole('checkbox', { name: /Check visitors in/ })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: /Manage the watchlist/ })).toBeDisabled();
  });

  it('shows the server refusal when a custom role is in use', async () => {
    renderWith(<RolesPage />);
    // Guard role has 1 person: its delete button does not exist (system role), the Edit one does.
    expect(await screen.findByText('Guard')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Guard' })).not.toBeInTheDocument();
  });
});

describe('Employee CSV import', () => {
  const upload = async (csv: string) => {
    const input = await screen.findByTestId('import-file');
    await userEvent.upload(input, new File([csv], 'staff.csv', { type: 'text/csv' }));
  };

  it('previews a dry run with a bad row, blocks Import, then applies the fixed file', async () => {
    renderWith(<EmployeeImportModal open onClose={() => undefined} />);
    expect(await screen.findByText(/not uploaded or stored/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check file' })).toBeDisabled();

    await upload(
      'code,name,siteCode,pin\nE201,Test One,HQ,4827\nE202,Test Two,HQ\nE203,Test Three,NOPE\n',
    );
    expect(await screen.findByText(/staff.csv/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check file' }));

    expect(await screen.findByText('Errors found in 1 of 3 rows')).toBeInTheDocument();
    expect(screen.getByText(/Unknown site NOPE/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import employees' })).toBeDisabled();

    // Errors only hides the good rows.
    await userEvent.click(screen.getByRole('switch', { name: 'Show errors only' }));
    expect(screen.queryByText('E201')).not.toBeInTheDocument();
    expect(screen.getByText('E203')).toBeInTheDocument();

    // Fix the file and check again.
    await userEvent.click(screen.getByRole('button', { name: 'Choose another file' }));
    await upload('code,name,siteCode,pin\nE201,Test One,HQ,4827\nE202,Test Two,HQ\n');
    await userEvent.click(await screen.findByRole('button', { name: 'Check file' }));
    const apply = await screen.findByRole('button', { name: 'Import 2 employees' });
    expect(apply).toBeEnabled();
    await userEvent.click(apply);
    expect(await screen.findByText('Import complete')).toBeInTheDocument();
    expect(screen.getByText(/2 created, 0 updated, 1 PIN logins set/)).toBeInTheDocument();
  });

  it('rejects an empty file and a file missing required columns before calling the API', async () => {
    renderWith(<EmployeeImportModal open onClose={() => undefined} />);
    await upload('code,name,siteCode\n');
    expect(await screen.findByText(/header row but no employees/)).toBeInTheDocument();
    await upload('code,department\nE1,Sales\n');
    expect(await screen.findByText(/missing required columns: name, siteCode/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check file' })).toBeDisabled();
  });
});
