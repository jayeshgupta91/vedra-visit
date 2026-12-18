/**
 * @file components/DynamicForm.spec.tsx
 * @module web/components
 *
 * DynamicForm renders every field type of the shared form definition, and `validateCustomData`
 * (the shared `buildCustomDataSchema`) accepts valid and rejects invalid answers per type.
 */
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { FormDefinition } from '@entrygate/shared';
import { cleanCustomData, initialCustomData, validateCustomData } from '@/lib/customData';
import { DynamicForm } from './DynamicForm';

const definition: FormDefinition = {
  consentText: 'I agree.',
  fields: [
    { key: 'company', label: 'Company', type: 'text', required: true },
    { key: 'notes', label: 'Notes', type: 'textarea', required: false },
    { key: 'headcount', label: 'Headcount', type: 'number', required: true },
    { key: 'altPhone', label: 'Alternate phone', type: 'phone', required: false },
    { key: 'email', label: 'Email', type: 'email', required: false },
    {
      key: 'workType',
      label: 'Work type',
      type: 'select',
      required: true,
      options: ['Electrical', 'Civil'],
    },
    { key: 'validTill', label: 'Valid till', type: 'date', required: false },
    { key: 'tools', label: 'Carrying tools', type: 'boolean', required: true },
  ],
};

function Harness({ initial = {} }: { initial?: Record<string, unknown> }) {
  const [value, setValue] = useState<Record<string, unknown>>({
    ...initialCustomData(definition),
    ...initial,
  });
  const result = validateCustomData(definition, value);
  return (
    <>
      <DynamicForm
        definition={definition}
        value={value}
        onChange={setValue}
        errors={result.ok ? undefined : result.errors}
      />
      <output data-testid="valid">{String(result.ok)}</output>
    </>
  );
}

describe('DynamicForm', () => {
  it('renders one labelled control per field type', () => {
    render(<Harness />);
    for (const label of [
      'Company',
      'Notes',
      'Headcount',
      'Alternate phone',
      'Email',
      'Work type',
      'Valid till',
      'Carrying tools',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getAllByRole('textbox').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole('spinbutton')).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
  });

  it('shows plain-language errors for missing required fields', () => {
    render(<Harness />);
    expect(screen.getByText('Please fill in "Company"')).toBeInTheDocument();
    expect(screen.getByText('Please fill in "Headcount"')).toBeInTheDocument();
    expect(screen.getByTestId('valid')).toHaveTextContent('false');
  });

  it('accepts typed text and becomes invalid for a bad phone', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ headcount: 3, workType: 'Civil' }} />);
    await user.type(screen.getByLabelText(/Company/), 'ABC Traders');
    await user.type(screen.getByLabelText('Alternate phone'), '12345');
    expect(
      screen.getByText('"Alternate phone" needs a 10-digit mobile number'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('valid')).toHaveTextContent('false');
    await user.clear(screen.getByLabelText('Alternate phone'));
    await user.type(screen.getByLabelText('Alternate phone'), '9876543210');
    expect(screen.getByTestId('valid')).toHaveTextContent('true');
  });
});

describe('validateCustomData', () => {
  const good = { company: 'ABC', headcount: 2, workType: 'Electrical', tools: false };

  it('accepts valid answers and drops empty optionals', () => {
    const r = validateCustomData(definition, { ...good, notes: '', email: null });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data).toEqual(good);
  });

  it.each([
    ['email', { ...good, email: 'not-an-email' }, 'email'],
    ['phone', { ...good, altPhone: '123' }, 'phone'],
    ['number', { ...good, headcount: 'many' }, 'number'],
    ['select', { ...good, workType: 'Magic' }, 'select'],
    ['date', { ...good, validTill: '31/12/2026' }, 'date'],
  ] as const)('rejects a bad %s', (_name, data, key) => {
    const r = validateCustomData(definition, data);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.values(r.errors)).toContain(key);
  });

  it('requires required fields and cleans values', () => {
    const r = validateCustomData(definition, { tools: true });
    expect(r.ok).toBe(false);
    expect(cleanCustomData(definition, { company: '  ABC  ', notes: '' })).toEqual({
      company: 'ABC',
    });
  });
});

describe('show-if rules', () => {
  const rules: FormDefinition = {
    consentText: 'I agree.',
    fields: [
      { key: 'hasLaptop', label: 'Has laptop', type: 'boolean', required: false },
      {
        key: 'serial',
        label: 'Laptop serial',
        type: 'text',
        required: true,
        showIf: { '==': [{ var: 'form.hasLaptop' }, true] },
      },
      {
        key: 'vendorOnly',
        label: 'Vendor code',
        type: 'text',
        required: false,
        showIf: { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] },
      },
    ],
  };

  it('hides a field until its rule holds, using form answers and visit facts', () => {
    const { rerender } = render(
      <DynamicForm definition={rules} value={{ hasLaptop: false }} onChange={() => undefined} />,
    );
    expect(screen.queryByLabelText(/Laptop serial/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Vendor code/)).not.toBeInTheDocument();
    rerender(
      <DynamicForm
        definition={rules}
        value={{ hasLaptop: true }}
        onChange={() => undefined}
        context={{ visit: { typeCode: 'VENDOR' } }}
      />,
    );
    expect(screen.getByLabelText(/Laptop serial/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Vendor code/)).toBeInTheDocument();
  });

  it('drops hidden fields when validating, like the server', () => {
    // The required serial is hidden (no laptop), so it is neither required nor kept.
    const ok = validateCustomData(rules, { hasLaptop: false, serial: 'stale' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.data).not.toHaveProperty('serial');
    expect(validateCustomData(rules, { hasLaptop: true }).ok).toBe(false);
    expect(validateCustomData(rules, { hasLaptop: true, serial: 'S1' }).ok).toBe(true);
  });
});
