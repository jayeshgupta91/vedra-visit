/**
 * @file features/visit/ShareBadge.spec.tsx
 * @module web/features/visit
 *
 * "Share PDF" on the visitor pass (ADR-064): the server is asked first and a refusal makes no file;
 * then the PDF goes to the share sheet, or only "Download" is offered where the browser cannot
 * share files. The drawing itself needs a real canvas, so it is stubbed here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { VisitSummary } from '@entrygate/shared';
import '@/i18n/screens';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { makeBadgePdf } from './badgePdf';
import { FALLBACK_TEMPLATE } from './passLayout';
import { ShareBadge } from './ShareBadge';

vi.mock('./badgePdf', async (original) => ({
  ...(await original<typeof import('./badgePdf')>()),
  makeBadgePdf: vi.fn(() => Promise.resolve(new Blob(['%PDF'], { type: 'application/pdf' }))),
}));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VISIT: VisitSummary = {
  id: id(1),
  status: 'CHECKED_IN',
  badgeNo: 'HQ-261219-0007',
  qrToken: 'token',
  visitor: { id: id(2), fullName: 'Asha Verma', mobileMasked: '98•••••210', photoFileId: null },
  visitorType: { id: id(3), code: 'VISITOR', name: 'Visitor', color: '#1d4ed8' },
  host: { id: id(4), name: 'Rohan Mehta', department: 'Engineering' },
  purpose: 'Meeting',
  gateIn: null,
  gateOut: null,
  createdAt: '2026-12-19T09:00:00.000Z',
  checkInAt: '2026-12-19T09:00:00.000Z',
  checkOutAt: null,
  expectedOutAt: '2026-12-19T17:00:00.000Z',
  overstay: false,
  approvalRequestedAt: null,
};

/** Renders the button; the server's answer to the "make a PDF" call is forced. */
function renderShare(answer: () => Response) {
  const calls: string[] = [];
  renderWithUser(
    <ShareBadge visit={VISIT} orgName="Demo Corp" template={FALLBACK_TEMPLATE} />,
    userOf('GUARD', MOCK_IDS.guard),
    '/',
    (mock) => (input, init) => {
      const url = String(input);
      if (!url.includes('/badge/pdf')) return mock(input, init);
      calls.push(url);
      return Promise.resolve(answer());
    },
  );
  return calls;
}

beforeEach(() => vi.mocked(makeBadgePdf).mockClear());
afterEach(() => {
  vi.unstubAllGlobals();
  resetTestApi();
});

describe('ShareBadge', () => {
  it('records the PDF, then hands it to the share sheet', async () => {
    const share = vi.fn((_data: ShareData) => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    const calls = renderShare(() => new Response(null, { status: 204 }));
    await userEvent.click(screen.getByRole('button', { name: /Share PDF/ }));
    await userEvent.click(await screen.findByRole('button', { name: /WhatsApp, Telegram/ }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`/visits/${VISIT.id}/badge/pdf`);
    // The file is drawn from the badge template, like the printed pass.
    expect(vi.mocked(makeBadgePdf).mock.calls[0]?.[0].template).toBe(FALLBACK_TEMPLATE);
    const file = share.mock.calls[0]?.[0].files?.[0];
    // The badge number only: a file name must not carry the visitor's name.
    expect(file?.name).toBe('visitor-pass_HQ-261219-0007.pdf');
    expect(file?.type).toBe('application/pdf');
  });

  it('offers only Download when the browser cannot share files', async () => {
    vi.stubGlobal('navigator', { ...navigator, share: undefined, canShare: undefined });
    renderShare(() => new Response(null, { status: 204 }));
    await userEvent.click(screen.getByRole('button', { name: /Share PDF/ }));
    expect(await screen.findByRole('button', { name: /Download/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /WhatsApp/ })).toBeNull();
  });

  it('makes no file when the server refuses', async () => {
    renderShare(
      () =>
        new Response(JSON.stringify({ code: 'BADGE_SHARE_DISABLED', message: 'off' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    await userEvent.click(screen.getByRole('button', { name: /Share PDF/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/switched off for this site/);
    expect(makeBadgePdf).not.toHaveBeenCalled();
  });
});
