/**
 * @file form-diff.spec.ts
 * @module visitor-types
 *
 * Unit tests of the form publish summary written to `CONFIG.FORM_PUBLISHED`.
 */
import type { FormDefinition } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { formDiff } from './form-diff.js';

const base: FormDefinition = {
  consentText: 'I consent.',
  fields: [
    { key: 'company', label: 'Company', type: 'text', required: true },
    { key: 'vehicleNo', label: 'Vehicle', type: 'text', required: false },
  ],
};

describe('formDiff', () => {
  it('reports an added field with its settings', () => {
    const after: FormDefinition = {
      ...base,
      fields: [
        ...base.fields,
        { key: 'laptopSerial', label: 'Laptop serial no.', type: 'text', required: false },
      ],
    };
    expect(formDiff(base, after)).toEqual([
      {
        field: 'fields.laptopSerial',
        from: null,
        to: { label: 'Laptop serial no.', type: 'text', required: false },
      },
    ]);
  });

  it('reports removed and changed fields, order and consent changes', () => {
    const after: FormDefinition = {
      consentText: 'New consent.',
      fields: [{ key: 'company', label: 'Company name', type: 'text', required: true }],
    };
    const fields = formDiff(base, after).map((c) => c.field);
    expect(fields).toEqual(['fields.company', 'fields.vehicleNo', 'consentText']);
  });

  it('reports nothing for an identical definition', () => {
    expect(formDiff(base, structuredClone(base))).toEqual([]);
  });

  it('treats the first version as all added', () => {
    expect(formDiff(null, base).map((c) => c.field)).toEqual([
      'fields.company',
      'fields.vehicleNo',
      'consentText',
    ]);
  });
});
