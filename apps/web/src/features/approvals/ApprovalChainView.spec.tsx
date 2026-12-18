/**
 * @file features/approvals/ApprovalChainView.spec.tsx
 * @module web/features/approvals
 *
 * Component test of the approval chain view: steps in order, each outcome as text, a countdown for
 * the open step, "you can answer" on the caller's row, and nothing (no crash) when the chain
 * cannot be read.
 */
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApprovalChain } from '@entrygate/shared';
import { resetTestApi, renderWithUser, userOf } from '@/test/renderWithUser';
import { ApprovalChainView } from './ApprovalChainView';

const VISIT = '00000000-0000-4000-8000-000000000710';
const row = (
  n: number,
  over: Partial<ApprovalChain['steps'][number]>,
): ApprovalChain['steps'][number] => ({
  id: `00000000-0000-4000-8000-00000000090${n}`,
  stepIndex: 0,
  approverType: 'HOST',
  approverLabel: 'Asha Rao',
  status: 'PENDING',
  dueAt: null,
  decidedAt: null,
  canDecide: false,
  ...over,
});

const chain = (steps: ApprovalChain['steps']): ApprovalChain => ({
  visitId: VISIT,
  policy: {
    id: '00000000-0000-4000-8000-000000000999',
    name: 'Vendor approval',
    version: 2,
    mode: 'ESCALATION',
  },
  onFinalTimeout: 'GUARD_OVERRIDE',
  guardMayAdmit: false,
  steps,
});

function withChain(body: unknown, status = 200) {
  return (mock: (i: string, init?: RequestInit) => Promise<Response>) =>
    (input: string, init?: RequestInit) =>
      input.includes('/approvals/visit/')
        ? Promise.resolve(
            new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json' },
            }),
          )
        : mock(input, init);
}

afterEach(() => resetTestApi());

describe('ApprovalChainView', () => {
  it('lists the steps with who, outcome and the open step countdown', async () => {
    const soon = new Date(Date.now() + 5 * 60_000).toISOString();
    renderWithUser(
      <ApprovalChainView visitId={VISIT} />,
      userOf('GUARD', '00000000-0000-4000-8000-000000000103'),
      '/',
      withChain(
        chain([
          row(1, { status: 'TIMED_OUT', dueAt: '2026-12-18T10:00:00Z' }),
          row(2, {
            stepIndex: 1,
            approverType: 'HOST_MANAGER',
            approverLabel: 'Neha Kapoor',
            dueAt: soon,
            canDecide: true,
          }),
        ]),
      ),
    );
    expect(await screen.findByText('Step 1')).toBeInTheDocument();
    expect(screen.getByText('Step 2')).toBeInTheDocument();
    expect(screen.getByText('No answer in time')).toBeInTheDocument();
    expect(screen.getByText('Host: Asha Rao')).toBeInTheDocument();
    expect(screen.getByText("Host's manager: Neha Kapoor")).toBeInTheDocument();
    expect(screen.getByText('Waiting')).toBeInTheDocument();
    expect(screen.getByText('You can answer')).toBeInTheDocument();
    expect(screen.getByText(/Answer due in 0[45]:/)).toBeInTheDocument();
    expect(screen.getByText('Rule: Vendor approval')).toBeInTheDocument();
  });

  it('shows who decided a finished step', async () => {
    renderWithUser(
      <ApprovalChainView visitId={VISIT} />,
      userOf('GUARD', '00000000-0000-4000-8000-000000000103'),
      '/',
      withChain(chain([row(1, { status: 'APPROVED', decidedAt: '2026-12-18T10:02:00Z' })])),
    );
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect(screen.getByText(/Asha Rao at /)).toBeInTheDocument();
  });

  it('renders nothing when the chain cannot be read', async () => {
    const { container } = renderWithUser(
      <ApprovalChainView visitId={VISIT} />,
      userOf('GUARD', '00000000-0000-4000-8000-000000000103'),
      '/',
      withChain({ code: 'FORBIDDEN', message: 'no' }, 403),
    );
    // Wait for the skeleton to go away, then expect no list.
    await new Promise((r) => setTimeout(r, 200));
    expect(container.querySelector('ol')).toBeNull();
  });
});
