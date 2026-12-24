/**
 * @file pages/host/MyVisitorsPage.spec.tsx
 * @module web/pages/host
 *
 * My visitors (ADR-062): every record shows its day and date, and reaching the end of the list
 * loads the next page until there are no older visitors.
 */
import { act, screen, waitFor } from '@testing-library/react';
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
        ? { items: [visit('v2', 'Old Visitor', '2026-10-05T04:30:00.000Z')], nextCursor: null }
        : { items: [visit('v1', 'New Visitor', '2026-12-17T09:05:00.000Z')], nextCursor: 'v1' };
      return Promise.resolve(page);
    }) as typeof client.apiRequest);
    renderWithUser(<MyVisitorsPage />, userOf('HOST', ASHA), '/host');

    expect(await screen.findByText('New Visitor')).toBeInTheDocument();
    expect(screen.getByText('Thu, 17 Dec 2026, 02:35 pm')).toBeInTheDocument();
    expect(screen.queryByText('Old Visitor')).toBeNull();

    await waitFor(() => expect(scrollToEnd).toBeDefined());
    act(() => scrollToEnd?.());
    expect(await screen.findByText('Old Visitor')).toBeInTheDocument();
    expect(screen.getByText('Mon, 05 Oct 2026, 10:00 am')).toBeInTheDocument();
    expect(screen.getByText('New Visitor')).toBeInTheDocument();
    expect(screen.queryByText('Show older visitors')).toBeNull();
  });
});
