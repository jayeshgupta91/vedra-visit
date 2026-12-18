/**
 * @file pages/guard/checkin/CheckinLayout.spec.tsx
 * @module web/pages/guard/checkin
 *
 * The wide-screen helpers of the check-in: the live visitor summary (empty values show a dash,
 * filled values show up) and the two-column DynamicForm layout switch.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DynamicForm } from '@/components/DynamicForm';
import { EMPTY_CHECKIN } from './checkinFlow';
import { VisitorSummary } from './CheckinLayout';

vi.mock('@/components/VisitorAvatar', () => ({
  VisitorAvatar: ({ name }: { name: string }) => <img alt={name} />,
}));

describe('VisitorSummary', () => {
  it('shows dashes until the guard has entered something', () => {
    render(<VisitorSummary variant="card" state={EMPTY_CHECKIN} type={undefined} />);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
  });

  it('fills in the name, mobile and host as the check-in progresses', () => {
    const state = {
      ...EMPTY_CHECKIN,
      fullName: 'Rahul Verma',
      mobile: '9000000001',
      host: { id: 'h1', name: 'Asha Rao', code: 'E001', department: null },
    };
    render(<VisitorSummary variant="card" state={state} type={undefined} />);
    expect(screen.getAllByText('Rahul Verma').length).toBeGreaterThan(0);
    expect(screen.getByText('9000000001')).toBeInTheDocument();
    expect(screen.getByText('Asha Rao')).toBeInTheDocument();
  });
});

describe('DynamicForm columns', () => {
  const definition = {
    fields: [
      { key: 'company', label: 'Company', type: 'text', required: false },
      { key: 'notes', label: 'Notes', type: 'textarea', required: false },
    ],
    consentText: 'ok',
  } as unknown as Parameters<typeof DynamicForm>[0]['definition'];

  it('lays out in a grid with long text on its own row when columns is 2', () => {
    const { container } = render(
      <DynamicForm definition={definition} value={{}} onChange={() => undefined} columns={2} />,
    );
    expect((container.firstChild as HTMLElement).style.display).toBe('grid');
    expect(container.querySelector<HTMLElement>('[data-field="notes"]')?.style.gridColumn).toBe(
      '1 / -1',
    );
  });

  it('stays a plain column by default', () => {
    const { container } = render(
      <DynamicForm definition={definition} value={{}} onChange={() => undefined} />,
    );
    expect((container.firstChild as HTMLElement).style.display).toBe('');
  });
});
