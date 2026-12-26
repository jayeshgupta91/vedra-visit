/**
 * @file visit-edit.spec.ts
 * @module visits
 *
 * Unit tests of the supervisor visit edit planner (ADR-026): editable states, the expected
 * check-out rules, customData merge + validation against the visit's own form, the masking/HMAC
 * of a changed ID number, and the audit diff (field names; only expectedOutAt with values).
 */
import { type FormDefinition, VisitStatus } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { AppException, ValidationFailedException } from '../../common/errors/app.exception.js';
import { type EditableVisit, planCustomDataEdit, planVisitEdit } from './visit-edit.js';

const definition: FormDefinition = {
  consentText: 'I consent.',
  fields: [
    { key: 'company', label: 'Company', type: 'text', required: true },
    { key: 'idNumber', label: 'ID number', type: 'text', required: true, sensitive: 'id_number' },
    { key: 'laptop', label: 'Laptop', type: 'boolean', required: false },
  ],
};

const checkInAt = new Date('2026-12-17T04:30:00.000Z');
const visit: EditableVisit = {
  status: VisitStatus.CHECKED_IN,
  purpose: 'Meeting',
  customData: { company: 'Acme', idNumber: 'XXXXXX1234' },
  checkInAt,
  expectedOutAt: new Date('2026-12-17T08:30:00.000Z'),
};
const hashId = (raw: string) => `hash(${raw})`;

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof AppException) return err.code;
    throw err;
  }
  return undefined;
}

describe('planVisitEdit: state rules', () => {
  it.each([VisitStatus.CHECKED_OUT, VisitStatus.REJECTED, VisitStatus.BLOCKED])(
    'refuses a %s visit with 409 INVALID_STATE',
    (status) => {
      expect(
        codeOf(() => planVisitEdit({ ...visit, status }, { purpose: 'x' }, definition, hashId)),
      ).toBe('INVALID_STATE');
    },
  );

  it('allows a pending visit to change its purpose', () => {
    const plan = planVisitEdit(
      { ...visit, status: VisitStatus.PENDING_APPROVAL, checkInAt: null, expectedOutAt: null },
      { purpose: 'Interview' },
      definition,
      hashId,
    );
    expect(plan.data).toEqual({ purpose: 'Interview' });
    expect(plan.changes).toEqual([{ field: 'purpose', from: '[changed]', to: '[changed]' }]);
  });

  it('refuses expectedOutAt on a pending visit and before check-in (400 INVALID_EXPECTED_OUT)', () => {
    expect(
      codeOf(() =>
        planVisitEdit(
          { ...visit, status: VisitStatus.PENDING_APPROVAL, checkInAt: null },
          { expectedOutAt: '2026-12-17T10:00:00.000Z' },
          definition,
          hashId,
        ),
      ),
    ).toBe('INVALID_EXPECTED_OUT');
    expect(
      codeOf(() =>
        planVisitEdit(visit, { expectedOutAt: checkInAt.toISOString() }, definition, hashId),
      ),
    ).toBe('INVALID_EXPECTED_OUT');
  });
});

describe('planVisitEdit: diff', () => {
  it('extending a stay records expectedOutAt from → to (a time, not personal data)', () => {
    const plan = planVisitEdit(
      visit,
      { expectedOutAt: '2026-12-17T16:00:00.000+05:30' },
      definition,
      hashId,
    );
    expect(plan.data).toEqual({ expectedOutAt: new Date('2026-12-17T10:30:00.000Z') });
    expect(plan.changes).toEqual([
      {
        field: 'expectedOutAt',
        from: '2026-12-17T08:30:00.000Z',
        to: '2026-12-17T10:30:00.000Z',
      },
    ]);
  });

  it('records changed answers by key only, never their values', () => {
    const plan = planVisitEdit(
      visit,
      { purpose: 'Audit', customData: { company: 'Globex', laptop: true } },
      definition,
      hashId,
    );
    expect(plan.changes.map((c) => c.field)).toEqual([
      'customData.company',
      'customData.laptop',
      'purpose',
    ]);
    const text = JSON.stringify(plan.changes);
    expect(text).not.toContain('Globex');
    expect(text).not.toContain('Audit');
    expect(plan.data.customData).toEqual({
      company: 'Globex',
      idNumber: 'XXXXXX1234',
      laptop: true,
    });
    expect(plan.data.idNumberHash).toBeUndefined();
  });

  it('an edit that changes nothing plans nothing', () => {
    const plan = planVisitEdit(
      visit,
      { purpose: 'Meeting', customData: { company: 'Acme', idNumber: 'XXXXXX1234' } },
      definition,
      hashId,
    );
    expect(plan).toEqual({ data: {}, changes: [] });
  });
});

describe('planCustomDataEdit', () => {
  it('validates the merged answers against the visit form (customData.<key> paths)', () => {
    let issues: unknown;
    try {
      planCustomDataEdit(definition, visit.customData, { company: '' }, hashId);
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationFailedException);
      issues = (err as ValidationFailedException).issues;
    }
    expect(issues).toEqual([expect.objectContaining({ path: 'customData.company' })]);
  });

  it('refuses a key the form never had', () => {
    expect(() =>
      planCustomDataEdit(definition, visit.customData, { unknownField: 'x' }, hashId),
    ).toThrow(ValidationFailedException);
  });

  it('a new ID number is stored masked and its HMAC replaces the visit hash', () => {
    const result = planCustomDataEdit(
      definition,
      visit.customData,
      { idNumber: 'abcde-9876f' },
      hashId,
    );
    expect(result.customData.idNumber).toBe('XXXXXX876F');
    expect(result.idNumber).toEqual({
      key: 'idNumber',
      masked: 'XXXXXX876F',
      hash: 'hash(abcde-9876f)',
    });
  });

  it('a new ID with the same last 4 still counts as a change (the hash differs)', () => {
    const plan = planVisitEdit(
      visit,
      { customData: { idNumber: 'ZZZZZZ1234' } },
      definition,
      hashId,
    );
    expect(plan.changes).toEqual([
      { field: 'customData.idNumber', from: '[changed]', to: '[changed]' },
    ]);
    expect(plan.data.idNumberHash).toBe('hash(ZZZZZZ1234)');
  });
});

describe('planCustomDataEdit: ID field with a pattern', () => {
  const withPattern: FormDefinition = {
    ...definition,
    fields: definition.fields.map((f) =>
      f.key === 'idNumber' ? { ...f, pattern: '[0-9]{12}', minLength: 12, maxLength: 12 } : f,
    ),
  };
  const stored = { company: 'Acme', idNumber: 'XXXXXXXX1234' };

  it('does not check the unchanged masked number against the pattern', () => {
    // Echoed by the edit form, and left out altogether.
    for (const incoming of [{ company: 'Beta', idNumber: 'XXXXXXXX1234' }, { company: 'Beta' }]) {
      const plan = planCustomDataEdit(withPattern, stored, incoming, hashId);
      expect(plan.customData).toEqual({ company: 'Beta', idNumber: 'XXXXXXXX1234' });
      expect(plan.idNumber).toBeNull();
    }
  });

  it('still checks a new number and other fields', () => {
    expect(() => planCustomDataEdit(withPattern, stored, { idNumber: '12' }, hashId)).toThrow(
      ValidationFailedException,
    );
    expect(() => planCustomDataEdit(withPattern, stored, { company: '' }, hashId)).toThrow(
      ValidationFailedException,
    );
    const plan = planCustomDataEdit(withPattern, stored, { idNumber: '999988887777' }, hashId);
    expect(plan.idNumber).toMatchObject({ hash: 'hash(999988887777)' });
  });
});
