/**
 * @file pages/admin/ReportsPage.spec.tsx
 * @module web/pages/admin
 *
 * The Reports screen against the mock API: the visitor list and its paging, masked mobiles, the
 * clickable charts and removable filters, the search text staying out of the URL, the Excel
 * request using the same filters, saved reports, and the empty and error states (table and phone).
 */
import {
  maskMobile,
  type AuthUser,
  type ConfigSnapshot,
  type ReportFilterOptions,
  type ReportRegisterPage,
  type VisitorType,
} from '@entrygate/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/api/queryClient';
import { load, save, type MockVisit } from '@/api/mock/mockVisits';
import { clearSnapshot, setSnapshotState } from '@/config/snapshotStore';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { setMobileViewport } from '@/test/viewport';
import ReportsPage from './ReportsPage';
// The page and the drawer load these lazily; importing them up front keeps a cold worker from
// spending the first test's time budget on the transform.
import '@/features/reports/ReportsScreen';
import '@/features/visit/VisitDetailDrawer';

const admin = userOf('ADMIN', MOCK_IDS.admin);
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Every request URL, and the body of every saved-report write. */
const calls: { url: string; method: string; body?: string }[] = [];
const record = (mock: Fetch): Fetch => {
  return (input, init) => {
    calls.push({
      url: input,
      method: init?.method ?? 'GET',
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
    });
    return mock(input, init);
  };
};

/** Query parameters of the last request to a report endpoint. */
const lastParams = (endpoint: string) => {
  const call = calls.filter((c) => c.url.includes(`/reports/${endpoint}?`)).at(-1);
  return Object.fromEntries(new URLSearchParams(call?.url.split('?')[1]));
};

function renderPage(
  url = '/admin/reports',
  user: AuthUser = admin,
  wrap: (mock: Fetch) => Fetch = record,
  client = createQueryClient(),
) {
  return renderWithUser(<ReportsPage />, user, url, wrap, client);
}

const location = () => screen.getByTestId('location').textContent ?? '';
/** The table's data rows (the header row and antd's measuring row are left out). */
const rows = () => document.querySelectorAll('tbody tr.ant-table-row');
const rowText = () => [...rows()].map((r) => r.textContent ?? '').join('|');

/** Adds `count` more checked-out visits, newest first after the seeded ones. */
function addVisits(count: number) {
  const state = load();
  const base = state.visits.find((v) => v.status === 'CHECKED_OUT') as MockVisit;
  for (let i = 1; i <= count; i++) {
    const checkInAt = new Date(Date.now() - 86_400_000 - i * 60_000).toISOString();
    state.visits.push({
      ...base,
      id: `00000000-0000-4000-8000-${String(900_000 + i).padStart(12, '0')}`,
      fullName: `Extra ${String(i).padStart(2, '0')}`,
      createdAt: checkInAt,
      checkInAt,
      checkOutAt: checkInAt,
    });
  }
  save(state);
}

beforeEach(() => {
  calls.length = 0;
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  setMobileViewport(false);
  clearSnapshot();
  resetTestApi();
});

describe('Visitor list', () => {
  it('shows every visit with all the columns and says how many the file will hold', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(6));
    for (const name of [
      'Visitor',
      'Badge no.',
      'Date',
      'In',
      'Out',
      'Minutes',
      'Mobile',
      'Type',
      'Host',
      'Department',
      'Purpose',
      'Status',
      'Gate in',
      'Gate out',
      'Met host',
    ]) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    // One site: no site column.
    expect(screen.queryByRole('columnheader', { name: 'Site' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Excel \(6 visits\)/ })).toBeInTheDocument();
  });

  it('adds the site column with more than one site, and drops "Met host" when it is off', async () => {
    setSnapshotState({
      snapshot: {
        version: 1,
        values: { 'visit.hostConfirmsMeeting': false },
        labels: {},
      } as unknown as ConfigSnapshot,
      etag: '"v1"',
      userId: admin.id,
      gateId: null,
    });
    renderPage('/admin/reports', admin, (mock) => async (input, init) => {
      const response = await mock(input, init);
      if (!input.includes('/reports/filter-options')) return response;
      const body = (await response.json()) as ReportFilterOptions;
      body.sites.push({ id: '00000000-0000-4000-8000-0000000000b2', name: 'Plant' });
      return new Response(JSON.stringify(body), { status: 200 });
    });
    expect(await screen.findByRole('columnheader', { name: 'Site' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Site' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Met host' })).not.toBeInTheDocument();
  });

  it('says the file holds at most 50,000 visits when more match', async () => {
    renderPage('/admin/reports', admin, (mock) => async (input, init) => {
      const response = await mock(input, init);
      if (!input.includes('/reports/register')) return response;
      const body = (await response.json()) as ReportRegisterPage;
      return new Response(JSON.stringify({ ...body, total: 60_000 }), { status: 200 });
    });
    expect(
      await screen.findByRole('button', { name: /Export Excel \(50000 visits\)/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/holds at most 50000 visits/)).toBeInTheDocument();
  });

  it('links a full mobile and shows a masked one as plain text', async () => {
    const first = renderPage();
    expect(await screen.findByRole('link', { name: '9820011122' })).toHaveAttribute(
      'href',
      'tel:9820011122',
    );
    first.unmount();

    // The mock masks for the guard account, which has no visitor.mobile_view.
    renderPage('/admin/reports', userOf('GUARD', MOCK_IDS.guard, ['report.view']));
    expect(await screen.findByText(maskMobile('9820011122') as string)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /982/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export Excel/ })).not.toBeInTheDocument();
  });

  it('pages on the server and keeps the page in the URL', async () => {
    addVisits(30);
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(screen.getByText('1 to 25 of 36')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Page 2' }));
    await waitFor(() => expect(rows()).toHaveLength(11));
    expect(location()).toContain('page=2');
    expect(lastParams('register')).toMatchObject({ page: '2', pageSize: '25' });
  });

  it('goes to the last page when the link points past it', async () => {
    renderPage('/admin/reports?page=9');
    await waitFor(() => expect(location()).not.toContain('page='));
    await waitFor(() => expect(rows()).toHaveLength(6));
  });

  it('opens the visit details with Enter on a row', async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(6));
    (rows()[0] as HTMLElement).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('shows one card per visit on a phone, with the filters behind a button', async () => {
    setMobileViewport(true);
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByRole('button', { name: 'Open the visit of Sanjay Verma' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Visitor type' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Filters/ }));
    expect(screen.getByRole('combobox', { name: 'Visitor type' })).toBeInTheDocument();
  });
});

describe('Filters', () => {
  it('filters by a clicked type, and the filter can be removed', async () => {
    const user = userEvent.setup();
    const vendor = load().types[1] as VisitorType;
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: `Show visits: ${vendor.name} (2)` }),
    );
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(location()).toContain(`type=${vendor.code}`);
    expect(rowText()).toContain('Arun Nair');

    await user.click(
      screen.getByRole('button', { name: `Remove filter: Visitor type: ${vendor.name}` }),
    );
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(location()).not.toContain('type=');
  });

  it('filters by a clicked host', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Show visits: Rahul Mehta (2)' }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(location()).toContain('host=');
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Host: Rahul Mehta' }),
    ).toBeInTheDocument();
  });

  it('sets both dates to a day chosen with the keyboard', async () => {
    const user = userEvent.setup();
    addVisits(1);
    renderPage();
    const chart = await screen.findByRole('group', { name: 'Visits by day' });
    const bars = within(chart).getAllByRole('button');
    // One tab stop for the whole chart, on the latest day with visits.
    expect(bars.filter((b) => b.getAttribute('tabindex') === '0')).toHaveLength(1);
    const today = bars.at(-1) as HTMLElement;
    today.focus();
    await user.keyboard('{ArrowLeft}');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(location()).toContain('from='));
    const params = new URLSearchParams(location().split('?')[1]);
    expect(params.get('from')).toBe(params.get('to'));
    expect(screen.getByRole('button', { name: /^Remove filter: Date:/ })).toBeInTheDocument();
  });

  it('keeps the search out of the URL and sends it, with the filters, to the list and the file', async () => {
    const user = userEvent.setup();
    renderPage('/admin/reports?status=CHECKED_IN');
    await waitFor(() => expect(rows()).toHaveLength(3));

    await user.type(screen.getByRole('searchbox'), 'sanjay');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(location()).toBe('/admin/reports?status=CHECKED_IN');

    await user.click(await screen.findByRole('button', { name: /Export Excel \(1 visit\)/ }));
    await waitFor(() => expect(lastParams('export')).toHaveProperty('format', 'xlsx'));
    const { page, pageSize, ...listed } = lastParams('register');
    expect({ page, pageSize }).toEqual({ page: '1', pageSize: '25' });
    expect(lastParams('export')).toEqual({ ...listed, format: 'xlsx' });
    expect(listed).toMatchObject({ q: 'sanjay', status: 'CHECKED_IN' });
    expect(lastParams('summary')).toEqual(listed);
  });

  it('restores the filters of a link and clears them all at once', async () => {
    const user = userEvent.setup();
    const state = load();
    const hostId = (state.visits[0] as MockVisit).hostId;
    renderPage(`/admin/reports?range=7&host=${hostId}&dept=Engineering`);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Host: Vikram Singh' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Clear filters/ }));
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(location()).toBe('/admin/reports?range=7');
  });

  it('saves the filters without the search text and applies them again', async () => {
    const user = userEvent.setup();
    renderPage('/admin/reports?status=CHECKED_IN');
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.type(screen.getByRole('searchbox'), 'sanjay');
    await user.click(screen.getByRole('button', { name: /Save this view/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/The search text is not saved/)).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox'), 'Inside');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('"Inside" saved.')).toBeInTheDocument();
    const body = calls.find((c) => c.method === 'POST' && c.url.endsWith('/reports/saved'))?.body;
    expect(body).toContain('CHECKED_IN');
    expect(body).not.toContain('sanjay');

    await user.click(screen.getByRole('button', { name: /Clear filters/ }));
    await waitFor(() => expect(rows()).toHaveLength(6));
    await user.click(screen.getByRole('combobox', { name: 'Saved reports' }));
    // The chosen report is already selected: pick it again from the list after clearing it.
    const clear = document.querySelector('.ant-select-clear');
    if (clear) await user.click(clear);
    await user.click(screen.getByRole('combobox', { name: 'Saved reports' }));
    await user.click(await screen.findByTitle('Inside'));
    await waitFor(() => expect(location()).toBe('/admin/reports?status=CHECKED_IN'));
  });
});

describe('Empty and error states', () => {
  it('offers to clear the filters when nothing matches', async () => {
    const user = userEvent.setup();
    renderPage('/admin/reports?type=NOPE');
    expect(await screen.findByText('No visits match these filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Excel \(0 visits\)/ })).toBeDisabled();
    await user.click(
      within(document.querySelector('.ant-table') as HTMLElement).getByRole('button', {
        name: 'Clear filters',
      }),
    );
    await waitFor(() => expect(rows()).toHaveLength(6));
  });

  it('shows the error, not "no visits", when the first load fails', async () => {
    renderPage(
      '/admin/reports',
      admin,
      (mock) => (input, init) =>
        input.includes('/reports/register')
          ? Promise.resolve(new Response('{"code":"INTERNAL","message":"x"}', { status: 500 }))
          : mock(input, init),
    );
    expect(
      await screen.findByRole('button', { name: /Try again/ }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No visits/)).not.toBeInTheDocument();
  });

  it('keeps the rows and says so when a reload fails', async () => {
    let broken = false;
    const client = createQueryClient();
    renderPage(
      '/admin/reports',
      admin,
      (mock) => (input, init) =>
        broken && input.includes('/reports/register')
          ? Promise.resolve(new Response('{"code":"FORBIDDEN","message":"x"}', { status: 403 }))
          : mock(input, init),
      client,
    );
    await waitFor(() => expect(rows()).toHaveLength(6));
    broken = true;
    await client.refetchQueries({ queryKey: ['reports', 'register'] });
    expect(await screen.findByRole('button', { name: /Try again/ })).toBeInTheDocument();
    expect(rows()).toHaveLength(6);
  });
});
