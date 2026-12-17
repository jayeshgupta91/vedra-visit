/**
 * @file features/admin/VisitorIdentifierSettings.spec.tsx
 * @module web/features/admin
 *
 * The admin "Visitor identifier" editor (ADR-024): type radio with explanations, CUSTOM-only
 * pattern and uppercase fields, the live "Test a value" box, the change warning and the saved
 * payload (validated with the shared schema).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VISITOR_IDENTIFIER, type VisitorIdentifierConfig } from '@entrygate/shared';
import { VisitorIdentifierEditor } from './VisitorIdentifierSettings';

/** Types text literally (userEvent.type treats { and [ as key descriptors). */
async function typeRaw(el: HTMLElement, text: string) {
  await userEvent.click(el);
  await userEvent.paste(text);
}

function setup(initial: VisitorIdentifierConfig = DEFAULT_VISITOR_IDENTIFIER) {
  const onSave = vi.fn();
  render(<VisitorIdentifierEditor initial={initial} onSave={onSave} />);
  return onSave;
}

describe('VisitorIdentifierEditor', () => {
  it('explains every identifier type and hides the pattern for non-custom types', () => {
    setup();
    for (const name of ['Mobile number', 'Email address', 'ID number', 'Custom code']) {
      expect(screen.getByRole('radio', { name: new RegExp(name) })).toBeInTheDocument();
    }
    expect(screen.getByText(/The default\. A valid 10-digit/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Allowed format/)).toBeNull();
  });

  it('warns that changing the type loses recognition of old visitors, only after a change', async () => {
    setup();
    expect(screen.queryByText(/will not be recognised/)).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /Email address/ }));
    expect(screen.getByText(/will not be recognised/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /Mobile number/ }));
    expect(screen.queryByText(/will not be recognised/)).toBeNull();
  });

  it('tests a value live against the draft (custom pattern, uppercase)', async () => {
    setup();
    await userEvent.click(screen.getByRole('radio', { name: /Custom code/ }));
    await typeRaw(screen.getByLabelText(/Allowed format/), String.raw`^EMP\d{4}$`);
    const box = screen.getByLabelText('Test a value');
    await userEvent.type(box, 'emp0042');
    expect(screen.getByText(/Accepted\. Stored and matched as: EMP0042/)).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, 'emp42');
    expect(screen.getByText(/Rejected:/)).toBeInTheDocument();
  });

  it('flags an invalid regular expression and blocks Save', async () => {
    setup();
    await userEvent.click(screen.getByRole('radio', { name: /Custom code/ }));
    await typeRaw(screen.getByLabelText(/Allowed format/), '[');
    expect(screen.getByText(/not a valid regular expression/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled();
  });

  it('saves the validated setting', async () => {
    const onSave = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Custom code/ }));
    const label = screen.getByLabelText('Label on the guard screen');
    await userEvent.clear(label);
    await userEvent.type(label, 'Employee code');
    await typeRaw(screen.getByLabelText(/Allowed format/), String.raw`^EMP\d{4}$`);
    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(onSave).toHaveBeenCalledWith({
      type: 'CUSTOM',
      label: 'Employee code',
      pattern: String.raw`^EMP\d{4}$`,
      uppercase: true,
    });
  });

  it('drops the pattern when switching away from a custom type', async () => {
    const onSave = setup({
      type: 'CUSTOM',
      label: 'Code',
      pattern: String.raw`^EMP\d{4}$`,
      uppercase: true,
    });
    await userEvent.click(screen.getByRole('radio', { name: /Email address/ }));
    await userEvent.click(screen.getByRole('button', { name: /Save/ }));
    const saved = onSave.mock.calls[0]?.[0] as VisitorIdentifierConfig;
    expect(saved.type).toBe('EMAIL');
    expect(saved.pattern).toBeUndefined();
  });
});
