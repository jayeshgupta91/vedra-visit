/**
 * @file pages/host/MyVisitorsPage.spec.tsx
 * @module web/pages/host
 *
 * My visitors (ADR-062): every record shows its day and date, with the check-out time once the
 * visitor left (with its own day after an overnight stay), no check-out time while they are inside
 * and only the arrival when they were never let in. Reaching the end of the list loads the next
 * page until there are no older visitors.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostVisitPage, VisitSummary } from '@entrygate/shared';
import * as client from '@/api/client';
import { renderWithUser, userOf } from '@/test/renderWithUser';
import MyVisitorsPage from './MyVisitorsPage';

/** Asha Rao, a mock HOST account. */
const ASHA = '00000000-0000-4000-8000-000000000201';

/** A closed visit. */
function visit(id: string, fullName: string, createdAt: string): VisitSummary {
  return {
    id,
    status: 'CHECKED_OUT',
    badgeNo: null,
    qrToken: null,
    visitor: { id: `p-${id}`, fullName, mobileMasked: '98xxxxxx21', photoFileId: null },
    visitorType: { id: 't', code: 'GUEST', name: 'Guest', color: '#1677FF' },
    host: { id: 'h', name: 'Asha Rao', department: null },
    purpose: 'Meeting',
    gateIn: null,
    gateOut: null,
    createdAt,
    checkInAt: createdAt,
    checkOutAt: createdAt,
    expectedOutAt: null,
    overstay: false,
    approvalRequestedAt: null,
  };
}

/** The day and time line of one visitor's card, as a screen reader gets it. */
function whenOf(name: string): string | null | undefined {
  return screen.getByText(name).closest('.ant-card')?.querySelector('[data-testid="visit-when"]')
    ?.textContent;
}

/** Reports the observed element as on screen (set by the IntersectionObserver stub). */
let scrollToEnd: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        scrollToEnd = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {
        scrollToEnd = undefined;
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('MyVisitorsPage', () => {
  it('shows day and date, and loads older visitors on scroll', async () => {
    const real = client.apiRequest;
    vi.spyOn(client, 'apiRequest').mockImplementation(((path: string, options?: never) => {
      if (!path.startsWith('/visits/mine')) return real(path, options);
      const page: HostVisitPage = path.includes('cursor=v1')
        ? {
            items: [
              {
                ...visit('v2', 'Old Visitor', '2026-10-05T04:30:00.000Z'),
                status: 'REJECTED',
                checkInAt: null,
                checkOutAt: null,
              },
            ],
            nextCursor: null,
          }
        : {
            items: [
              {
                ...visit('v0', 'Inside Visitor', '2026-12-18T09:05:00.000Z'),
                status: 'CHECKED_IN',
                checkOutAt: null,
              },
              {
                ...visit('v1', 'New Visitor', '2026-12-17T09:05:00.000Z'),
                checkOutAt: '2026-12-17T10:40:00.000Z',
              },
              {
                // 11:30 pm to 1:15 am in India.
                ...visit('v3', 'Night Visitor', '2026-12-14T18:00:00.000Z'),
                checkOutAt: '2026-12-14T19:45:00.000Z',
              },
            ],
            nextCursor: 'v1',
          };
      return Promise.resolve(page);
    }) as typeof client.apiRequest);
    renderWithUser(<MyVisitorsPage />, userOf('HOST', ASHA), '/host');

    expect(await screen.findByText('New Visitor')).toBeInTheDocument();
    expect(whenOf('New Visitor')).toBe('Thu, 17 Dec 2026 In: 02:35 pm – Out: 04:10 pm');
    // Overnight: the day of leaving is shown too.
    expect(whenOf('Night Visitor')).toBe(
      'Mon, 14 Dec 2026 In: 11:30 pm – Tue, 15 Dec 2026 Out: 01:15 am',
    );
    // Still inside: a check-in time but no check-out time.
    expect(whenOf('Inside Visitor')).toBe('Fri, 18 Dec 2026 In: 02:35 pm');
    expect(screen.queryByText('Old Visitor')).toBeNull();

    await waitFor(() => expect(scrollToEnd).toBeDefined());
    act(() => scrollToEnd?.());
    expect(await screen.findByText('Old Visitor')).toBeInTheDocument();
    // Never let in: only when they came to the gate.
    expect(whenOf('Old Visitor')).toBe('Mon, 05 Oct 2026 10:00 am');
    expect(screen.getByText('New Visitor')).toBeInTheDocument();
    expect(screen.queryByText('Show older visitors')).toBeNull();
  });

  it('searches and filters on the server, and closing the search box ends the search', async () => {
    const real = client.apiRequest;
    const asked: string[] = [];
    vi.spyOn(client, 'apiRequest').mockImplementation(((path: string, options?: never) => {
      if (!path.startsWith('/visits/mine')) return real(path, options);
      asked.push(path);
      const none = path.includes('q=');
      const page: HostVisitPage = {
        items: none ? [] : [visit('v1', 'New Visitor', '2026-12-17T09:05:00.000Z')],
        nextCursor: null,
      };
      return Promise.resolve(page);
    }) as typeof client.apiRequest);
    renderWithUser(<MyVisitorsPage />, userOf('HOST', ASHA), '/host');
    await screen.findByText('New Visitor');

    const icon = screen.getByRole('button', { name: 'Search name or number' });
    await userEvent.click(icon);
    await userEvent.type(screen.getByRole('textbox', { name: 'Search name or number' }), '98200');
    expect(await screen.findByText('No visitors match.')).toBeInTheDocument();
    expect(asked.at(-1)).toContain('q=98200');
    await userEvent.click(icon);
    expect(await screen.findByText('New Visitor')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Filter by date or status' }));
    await userEvent.click(screen.getByText('Left', { selector: '.ant-segmented-item-label' }));
    await waitFor(() => expect(asked.at(-1)).toContain('status=CHECKED_OUT'));
    await userEvent.click(screen.getByText('Today'));
    await waitFor(() => expect(asked.at(-1)).toMatch(/from=\d{4}-\d{2}-\d{2}&to=/));
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });
});
