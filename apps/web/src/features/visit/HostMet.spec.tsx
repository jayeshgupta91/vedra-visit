/**
 * @file features/visit/HostMet.spec.tsx
 * @module web/features/visit
 *
 * "Met host" (ADR-050): the status chip and check-out warning rules, and the host's one-tap
 * "Mark as met" on My visitors against the mock API (Kavita Joshi is inside, hosted by Asha Rao,
 * not yet met; Sanjay Verma is inside and already met). Another host's tap is refused.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, userOf } from '@/test/renderWithUser';
import MyVisitorsPage from '@/pages/host/MyVisitorsPage';
import { HostMetTag, MarkMetButton } from './HostMet';
import { hostMetEnabled, needsMetWarning } from './hostMetModel';

/** The button around a label text (fails the test when there is none). */
function buttonOf(el: HTMLElement): HTMLButtonElement {
  const button = el.closest('button');
  if (!button) throw new Error('no button around the text');
  return button;
}

/** Asha Rao, a mock HOST account (employee E001). */
const ASHA = '00000000-0000-4000-8000-000000000201';
/** Kavita Joshi's visit in the mock seed (inside, host Asha Rao, not met). */
const KAVITA_VISIT = '00000000-0000-4000-8000-000000000702';

describe('HostMet rules', () => {
  it('is off when the API leaves hostMetAt out, and warns only when not confirmed', () => {
    expect(hostMetEnabled({})).toBe(false);
    expect(hostMetEnabled({ hostMetAt: null })).toBe(true);
    expect(needsMetWarning({})).toBe(false);
    expect(needsMetWarning({ hostMetAt: null })).toBe(true);
    expect(needsMetWarning({ hostMetAt: '2026-12-20T06:12:00.000Z' })).toBe(false);
  });

  it('shows "Met host · time", "Not met yet" while inside, and nothing when off', () => {
    const { rerender, container } = render(
      <HostMetTag
        visit={{ id: 'v', status: 'CHECKED_IN', hostMetAt: '2026-12-20T06:12:00.000Z' }}
      />,
    );
    expect(screen.getByText(/^Met host · /)).toBeInTheDocument();
    rerender(<HostMetTag visit={{ id: 'v', status: 'CHECKED_IN', hostMetAt: null }} />);
    expect(screen.getByText('Not met yet')).toBeInTheDocument();
    // A closed visit that was never confirmed: no "not met yet" any more.
    rerender(<HostMetTag visit={{ id: 'v', status: 'CHECKED_OUT', hostMetAt: null }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<HostMetTag visit={{ id: 'v', status: 'CHECKED_IN' }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Mark as met (host)', () => {
  it('lets the host confirm a visitor who is inside with one tap', async () => {
    renderWithUser(<MyVisitorsPage />, userOf('HOST', ASHA), '/host');
    await userEvent.click(buttonOf(await screen.findByText('Mark as met')));
    expect(await screen.findByText(/^Met at /)).toBeInTheDocument();
    expect(screen.queryByText('Mark as met')).toBeNull();
  });

  it("refuses someone who is not the visit's host", async () => {
    renderWithUser(
      <MarkMetButton visit={{ id: KAVITA_VISIT, status: 'CHECKED_IN', hostMetAt: null }} />,
      userOf('ADMIN', MOCK_IDS.director),
      '/host',
    );
    await userEvent.click(buttonOf(screen.getByText('Mark as met')));
    expect(
      await screen.findByText('Only the host this visitor came to see can confirm the meeting.'),
    ).toBeInTheDocument();
  });
});
