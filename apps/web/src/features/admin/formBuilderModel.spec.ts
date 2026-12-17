/**
 * @file features/admin/formBuilderModel.spec.ts
 * @module web/features/admin
 *
 * The form builder model: add / remove / reorder, key generation, locked keys of published fields
 * and the publish payload, which must satisfy the shared `PublishFormSchema` (the API contract of
 * `PUT /admin/visitor-types/:id/form`).
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- tests index rows they just created */
import { describe, expect, it } from 'vitest';
import { PublishFormSchema, type FormDefinition } from '@entrygate/shared';
import {
  addRow,
  buildPublishPayload,
  keyFromLabel,
  moveRow,
  removeRow,
  toRows,
  updateRow,
  validateBuilder,
} from './formBuilderModel';

const published: FormDefinition = {
  consentText: 'I agree to the visitor policy.',
  fields: [
    { key: 'company', label: 'Company', type: 'text', required: true },
    { key: 'idNumber', label: 'ID number', type: 'text', required: true, sensitive: 'id_number' },
  ],
};

describe('formBuilderModel', () => {
  it('builds a key from a label', () => {
    expect(keyFromLabel('Laptop serial no.')).toBe('laptopSerialNo');
    expect(keyFromLabel('1st gate pass')).toMatch(/^[a-z][a-zA-Z0-9]*$/);
    expect(keyFromLabel('')).toBe('field');
  });

  it('adds a field whose key follows the label, and publishes the scene-1 payload', () => {
    let rows = toRows(published);
    rows = addRow(rows);
    const uid = rows[2]!.uid;
    rows = updateRow(rows, uid, { label: 'Laptop serial no.' });
    expect(rows[2]!.field.key).toBe('laptopSerialNo');
    expect(rows[2]!.isNew).toBe(true);

    const payload = buildPublishPayload(rows, published.consentText);
    expect(PublishFormSchema.safeParse(payload).success).toBe(true);
    expect(payload.definition.fields.map((f) => f.key)).toEqual([
      'company',
      'idNumber',
      'laptopSerialNo',
    ]);
    // Sensitivity of published fields survives; empty optional strings are not sent.
    expect(payload.definition.fields[1]!.sensitive).toBe('id_number');
    expect(payload.definition.fields[2]).toEqual({
      key: 'laptopSerialNo',
      label: 'Laptop serial no.',
      type: 'text',
      required: false,
    });
  });

  it('never changes the key of a published field when its label changes', () => {
    let rows = toRows(published);
    rows = updateRow(rows, rows[0]!.uid, { label: 'Company or firm' });
    expect(rows[0]!.field.key).toBe('company');
  });

  it('reorders and removes', () => {
    let rows = toRows(published);
    rows = moveRow(rows, rows[1]!.uid, -1);
    expect(rows.map((r) => r.field.key)).toEqual(['idNumber', 'company']);
    expect(moveRow(rows, rows[0]!.uid, -1).map((r) => r.field.key)).toEqual([
      'idNumber',
      'company',
    ]);
    rows = removeRow(rows, rows[0]!.uid);
    expect(rows.map((r) => r.field.key)).toEqual(['company']);
  });

  it('rejects an empty label, a dropdown without options and duplicate keys', () => {
    let rows = addRow(toRows(published));
    expect(validateBuilder(rows, published.consentText).ok).toBe(false);

    rows = updateRow(rows, rows[2]!.uid, { label: 'Work type', type: 'select', options: [] });
    const noOptions = validateBuilder(rows, published.consentText);
    expect(noOptions.ok).toBe(false);

    rows = updateRow(rows, rows[2]!.uid, { options: ['Electrical', 'Civil'] });
    expect(validateBuilder(rows, published.consentText).ok).toBe(true);

    rows = updateRow(rows, rows[2]!.uid, { key: 'company' });
    expect(validateBuilder(rows, published.consentText).ok).toBe(false);
  });

  it('requires the consent text', () => {
    expect(validateBuilder(toRows(published), '   ').ok).toBe(false);
  });
});
