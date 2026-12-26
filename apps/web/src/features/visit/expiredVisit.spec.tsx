/**
 * @file features/visit/expiredVisit.spec.tsx
 * @module web/features/visit
 *
 * An expired request (nobody answered by the end of the day): a final screen at the gate with no
 * pass and no Print, a status filter in the log, a readable audit line, its job and its setting.
 */
import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { VisitDetail, VisitListResponse } from '@entrygate/shared';
import { apiRequest, setFetchImplementation, tokenStore } from '@/api/client';
import { createMockFetch } from '@/api/mock/mockServer';
import { StatusTag } from '@/components/VisitTags';
import { JobsView } from '@/features/admin7/JobsView';
import { actionText } from '@/features/audit/auditText';
import SettingsTab from '@/features/studio/SettingsTab';
import VisitStatusPage from '@/pages/guard/VisitStatusPage';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';

const guard = userOf('GUARD', MOCK_IDS.guard);
const admin = userOf('ADMIN', MOCK_IDS.admin);

afterEach(resetTestApi);

/** Some visit of the mock API, to be answered as expired. */
async function someVisit(): Promise<VisitDetail> {
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${MOCK_IDS.guard}.${Date.now()}`);
  const list = await apiRequest<VisitListResponse>('/visits?status=CHECKED_IN');
  return apiRequest<VisitDetail>(`/visits/${list.items[0]?.id}`);
}

describe('expired visit', () => {
  it('is a final screen without pass or Print, offering a new check-in', async () => {
    const visit = await someVisit();
    const expired = { ...visit, status: 'EXPIRED', badgeNo: null };
    renderWithUser(
      <Routes>
        <Route path="/guard/visit/:visitId" element={<VisitStatusPage />} />
      </Routes>,
      guard,
      `/guard/visit/${visit.id}`,
      (mock) => (input, init) =>
        input.endsWith(`/visits/${visit.id}`)
          ? Promise.resolve(new Response(JSON.stringify(expired), { status: 200 }))
          : mock(input, init),
    );

    expect(await screen.findByText('Request expired')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Check-in/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Print/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve|Override/ })).not.toBeInTheDocument();
    expect(document.querySelector('.eg-badge-print')).toBeNull();
  });

  it('has a neutral status tag', () => {
    renderWithUser(<StatusTag status="EXPIRED" />, guard);
    const tag = screen.getByText('Expired').closest('.ant-tag') as HTMLElement;
    expect(tag.className).not.toMatch(/red|gold|green|blue/);
  });

  it('reads well in the audit trail', () => {
    expect(actionText({ category: 'VISIT', action: 'VISIT.PENDING_EXPIRED' })).toBe(
      'waiting visit expired',
    );
  });

  it('has its job listed by name', async () => {
    renderWithUser(<JobsView />, admin);
    expect(await screen.findByText('Unanswered requests')).toBeInTheDocument();
    expect(screen.queryByText(/^a7\./)).not.toBeInTheDocument();
  });

  it('can be switched off in the generated settings', async () => {
    renderWithUser(<SettingsTab />, admin);
    expect(await screen.findByTestId('setting-visit.expirePendingAtDayEnd')).toBeInTheDocument();
  });
});
