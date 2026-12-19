/**
 * @file pages/guard/checkin/steps.spec.tsx
 * @module web/pages/guard/checkin
 *
 * The configurable first check-in screen (ADR-024): the text input for non-mobile identifiers
 * (configured label and help text, keyboard hints, the shared normaliser's error message) and the
 * repeat-visitor card (photo, name, identifier, visit count, last host, the two actions), and the
 * contact number on file (ADR-053): masked read-only, "Change number" → empty input, "Keep".
 */
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { VisitorIdentifierConfig, VisitorLookupResponse } from '@entrygate/shared';
import { EMPTY_CHECKIN, identifierInputProps, type CheckInState } from './checkinFlow';
import { ContactMobileField, IdentifierInput, RepeatVisitorCard } from './steps';

// The avatar fetches the photo blob through the API; the card test only needs to know it is shown.
vi.mock('@/components/VisitorAvatar', () => ({
  VisitorAvatar: ({ fileId, name }: { fileId: string | null; name: string }) => (
    <img alt={name} data-file={fileId ?? ''} />
  ),
}));

const custom: VisitorIdentifierConfig = {
  type: 'CUSTOM',
  label: 'Employee code',
  helpText: 'As printed on the pass',
  pattern: String.raw`^EMP\d{4}$`,
  uppercase: true,
};

describe('IdentifierInput', () => {
  it('shows the configured label and help text', () => {
    render(<IdentifierInput cfg={custom} value="" onChange={() => undefined} />);
    expect(screen.getByLabelText('Employee code')).toBeInTheDocument();
    expect(screen.getByText('As printed on the pass')).toBeInTheDocument();
  });

  it('reports typed text to the caller', async () => {
    const onChange = vi.fn();
    render(<IdentifierInput cfg={custom} value="" onChange={onChange} />);
    await userEvent.type(screen.getByLabelText('Employee code'), 'E');
    expect(onChange).toHaveBeenCalledWith('E');
  });

  it('shows the normaliser message for a value that does not match, none while empty', () => {
    const { rerender } = render(
      <IdentifierInput cfg={custom} value="" onChange={() => undefined} />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    // For CUSTOM the message is the help text (the pattern is not shown to the guard).
    rerender(<IdentifierInput cfg={custom} value="EMP42" onChange={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('As printed on the pass');
    rerender(<IdentifierInput cfg={custom} value="emp0042" onChange={() => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the email error for a bad email', () => {
    const email: VisitorIdentifierConfig = { type: 'EMAIL', label: 'Email', uppercase: true };
    render(<IdentifierInput cfg={email} value="nope" onChange={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address');
  });

  it('picks the right on-screen keyboard and capitalisation', () => {
    expect(identifierInputProps({ type: 'MOBILE', label: 'M', uppercase: true })).toMatchObject({
      inputMode: 'tel',
      type: 'tel',
    });
    expect(identifierInputProps({ type: 'EMAIL', label: 'E', uppercase: true })).toMatchObject({
      inputMode: 'email',
      autoCapitalize: 'none',
      type: 'email',
    });
    expect(identifierInputProps({ type: 'ID_NUMBER', label: 'I', uppercase: true })).toMatchObject({
      inputMode: 'text',
      autoCapitalize: 'characters',
    });
    expect(identifierInputProps(custom).autoCapitalize).toBe('characters');
    expect(identifierInputProps({ ...custom, uppercase: false }).autoCapitalize).toBe('none');
  });
});

const visitor: NonNullable<VisitorLookupResponse['visitor']> = {
  id: '00000000-0000-4000-8000-000000000009',
  mobileMasked: '98xxxxxx10',
  mobile: '9876543210',
  identifier: { type: 'MOBILE', display: '9876543210' },
  fullName: 'Rahul Sharma',
  photoFileId: '00000000-0000-4000-8000-000000000010',
  visitCount: 7,
  lastVisitAt: '2026-12-10T09:00:00.000Z',
  lastCustomData: {},
  lastVisitorTypeId: null,
  lastHost: { id: '00000000-0000-4000-8000-000000000011', name: 'Asha Rao' },
};

describe('RepeatVisitorCard', () => {
  it('shows the stored photo, name, identifier, visit count and last host', () => {
    render(
      <RepeatVisitorCard
        visitor={visitor}
        quickReady
        onQuick={() => undefined}
        onContinue={() => undefined}
      />,
    );
    expect(screen.getByRole('img', { name: 'Rahul Sharma' })).toHaveAttribute(
      'data-file',
      visitor.photoFileId,
    );
    expect(screen.getByText('Rahul Sharma')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText(/Visits: 7/)).toBeInTheDocument();
    expect(screen.getByText(/Asha Rao/)).toBeInTheDocument();
  });

  it('offers Same as last time (one tap) and Change details', async () => {
    const onQuick = vi.fn();
    const onContinue = vi.fn();
    render(
      <RepeatVisitorCard visitor={visitor} quickReady onQuick={onQuick} onContinue={onContinue} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Same as last time/ }));
    expect(onQuick).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: /Change details/ }));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('hides Same as last time when the shortcut is not possible', () => {
    render(
      <RepeatVisitorCard
        visitor={visitor}
        quickReady={false}
        onQuick={() => undefined}
        onContinue={() => undefined}
      />,
    );
    expect(screen.queryByRole('button', { name: /Same as last time/ })).toBeNull();
  });
});

describe('ContactMobileField (number on file, ADR-053)', () => {
  /** Holds the check-in state like FlowRunner does and exposes the latest value to the test. */
  function Harness({ start, seen }: { start: CheckInState; seen: (s: CheckInState) => void }) {
    const [state, setState] = useState(start);
    seen(state);
    return (
      <ContactMobileField
        state={state}
        patch={(changes) => setState((s) => ({ ...s, ...changes }))}
        invalid={false}
      />
    );
  }
  const onFile: CheckInState = {
    ...EMPTY_CHECKIN,
    knownMobile: { masked: '98xxxxxx10', from: 'VISITOR' },
  };

  it('shows the masked number read-only, then an empty input after "Change number"', async () => {
    let latest = onFile;
    render(<Harness start={onFile} seen={(s) => (latest = s)} />);
    const field = screen.getByLabelText(/Visitor mobile number/);
    expect(field).toHaveValue('98xxxxxx10');
    expect(field).toHaveAttribute('readonly');
    await userEvent.click(screen.getByRole('button', { name: 'Change number' }));
    const input = screen.getByLabelText(/Visitor mobile number/);
    expect(input).toHaveValue('');
    expect(input).not.toHaveAttribute('readonly');
    expect(latest.knownMobile).toBeNull();
    await userEvent.type(input, '91234-56789');
    expect(latest.mobile).toBe('9123456789');
  });

  it('"Keep the number on file" restores the masked number and clears the typed one', async () => {
    let latest = onFile;
    render(<Harness start={onFile} seen={(s) => (latest = s)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change number' }));
    await userEvent.type(screen.getByLabelText(/Visitor mobile number/), '91');
    await userEvent.click(screen.getByRole('button', { name: 'Keep the number on file' }));
    expect(latest).toMatchObject({
      mobile: '',
      knownMobile: { masked: '98xxxxxx10', from: 'VISITOR' },
    });
    expect(screen.getByLabelText(/Visitor mobile number/)).toHaveValue('98xxxxxx10');
  });

  it('is a plain input when no number is on file', () => {
    render(<Harness start={EMPTY_CHECKIN} seen={() => undefined} />);
    expect(screen.getByLabelText(/Visitor mobile number/)).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Change number' })).toBeNull();
  });
});
