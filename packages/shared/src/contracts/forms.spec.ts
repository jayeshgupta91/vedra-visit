/**
 * @file contracts/forms.spec.ts
 * @module shared/contracts
 *
 * Tests the form definition rules and `buildCustomDataSchema` (ROADMAP Step 3 "Form→Zod parity"):
 * show-if rules are validated on save; hidden fields are neither validated nor kept; extra
 * validation (pattern, min/max, minLength) applies; forms without rules behave as before.
 * The web (lib/customData.ts) and the API (visits.service.ts) call this same function, so these
 * cases are the client = server contract.
 */
import { describe, expect, it } from 'vitest';
import {
  type FormDefinition,
  FormDefinitionSchema,
  buildCustomDataSchema,
  definitionForStoredAnswers,
  visibleFormFieldKeys,
} from './forms.js';
import { FlowDefinitionSchema } from './flows.js';

const consentText = 'I agree.';

const laptopForm: FormDefinition = FormDefinitionSchema.parse({
  consentText,
  fields: [
    { key: 'laptop', label: 'Laptop', type: 'boolean', required: true },
    {
      key: 'laptopSerial',
      label: 'Laptop serial',
      type: 'text',
      required: true,
      pattern: '[A-Z0-9]{6,12}',
      showIf: { '==': [{ var: 'form.laptop' }, true] },
    },
    {
      key: 'vendorPass',
      label: 'Vendor pass',
      type: 'text',
      required: true,
      showIf: { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] },
    },
  ],
});

describe('FormDefinitionSchema', () => {
  it('rejects show-if rules with unknown operators, variables or a self-reference', () => {
    const bad = (showIf: unknown) =>
      FormDefinitionSchema.safeParse({
        consentText,
        fields: [
          { key: 'a', label: 'A', type: 'text' },
          { key: 'b', label: 'B', type: 'text', showIf },
        ],
      }).success;
    expect(bad({ '==': [{ var: 'form.a' }, 'x'] })).toBe(true);
    expect(bad({ method: [{ var: 'form.a' }, 'toString'] })).toBe(false);
    expect(bad({ '==': [{ var: 'form.zzz' }, 'x'] })).toBe(false);
    expect(bad({ '==': [{ var: 'form.b' }, 'x'] })).toBe(false);
    expect(bad({ '>': [{ var: 'time.hour' }, 18] })).toBe(false);
  });

  it('checks pattern, min/max placement', () => {
    const parse = (field: Record<string, unknown>) =>
      FormDefinitionSchema.safeParse({ consentText, fields: [{ key: 'a', label: 'A', ...field }] })
        .success;
    expect(parse({ type: 'text', pattern: '[A-Z]+' })).toBe(true);
    expect(parse({ type: 'text', pattern: '([' })).toBe(false);
    expect(parse({ type: 'number', pattern: '1' })).toBe(false);
    expect(parse({ type: 'text', min: 1 })).toBe(false);
    expect(parse({ type: 'number', min: 5, max: 1 })).toBe(false);
  });
});

describe('buildCustomDataSchema with show-if', () => {
  it('ignores a hidden required field and drops its answer', () => {
    const schema = buildCustomDataSchema(laptopForm, { visit: { typeCode: 'GUEST' } });
    const out = schema.safeParse({ laptop: false, laptopSerial: 'garbage!', vendorPass: '' });
    expect(out.success).toBe(true);
    expect(out.data).toEqual({ laptop: false });
  });

  it('validates a shown field (required + pattern)', () => {
    const schema = buildCustomDataSchema(laptopForm, { visit: { typeCode: 'GUEST' } });
    const missing = schema.safeParse({ laptop: true });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['laptopSerial']);
    expect(schema.safeParse({ laptop: true, laptopSerial: 'bad' }).success).toBe(false);
    expect(schema.safeParse({ laptop: true, laptopSerial: 'ABC1234' }).data).toEqual({
      laptop: true,
      laptopSerial: 'ABC1234',
    });
  });

  it('uses the visit context for visit.* variables', () => {
    expect(
      buildCustomDataSchema(laptopForm, { visit: { typeCode: 'VENDOR' } }).safeParse({
        laptop: false,
      }).success,
    ).toBe(false);
    expect(
      visibleFormFieldKeys(laptopForm, { laptop: true }, { visit: { typeCode: 'VENDOR' } }),
    ).toEqual(['laptop', 'laptopSerial', 'vendorPass']);
  });

  it('still refuses unknown keys', () => {
    const schema = buildCustomDataSchema(laptopForm);
    expect(schema.safeParse({ laptop: false, smuggled: 1 }).success).toBe(false);
  });

  it('hides chains: a field depending on a hidden field is hidden too', () => {
    const def = FormDefinitionSchema.parse({
      consentText,
      fields: [
        { key: 'a', label: 'A', type: 'boolean' },
        { key: 'b', label: 'B', type: 'text', showIf: { var: 'form.a' } },
        {
          key: 'c',
          label: 'C',
          type: 'text',
          required: true,
          showIf: { '==': [{ var: 'form.b' }, 'x'] },
        },
      ],
    });
    // b is hidden (a false), so its stale 'x' must not reveal c.
    expect(visibleFormFieldKeys(def, { a: false, b: 'x' })).toEqual(['a']);
    expect(buildCustomDataSchema(def).safeParse({ a: false, b: 'x' }).success).toBe(true);
  });
});

describe('buildCustomDataSchema without rules (unchanged behaviour)', () => {
  const def = FormDefinitionSchema.parse({
    consentText,
    fields: [
      { key: 'company', label: 'Company', type: 'text', required: true, minLength: 2 },
      { key: 'people', label: 'People', type: 'number', min: 1, max: 10 },
    ],
  });
  it('enforces required, minLength and min/max', () => {
    const schema = buildCustomDataSchema(def);
    expect(schema.safeParse({ company: 'Acme' }).success).toBe(true);
    expect(schema.safeParse({ company: '' }).success).toBe(false);
    expect(schema.safeParse({ company: 'A' }).success).toBe(false);
    expect(schema.safeParse({ company: 'Acme', people: 11 }).success).toBe(false);
    expect(schema.safeParse({ company: 'Acme', people: '' }).success).toBe(true);
  });
});

describe('FlowDefinitionSchema guardrails', () => {
  it('requires MOBILE first, REVIEW last, unique steps and valid enabledIf', () => {
    const ok = { steps: [{ id: 'MOBILE' }, { id: 'PHOTO' }, { id: 'REVIEW' }] };
    expect(FlowDefinitionSchema.safeParse(ok).success).toBe(true);
    expect(
      FlowDefinitionSchema.safeParse({ steps: [{ id: 'PHOTO' }, { id: 'REVIEW' }] }).success,
    ).toBe(false);
    expect(
      FlowDefinitionSchema.safeParse({ steps: [{ id: 'MOBILE' }, { id: 'PHOTO' }] }).success,
    ).toBe(false);
    expect(
      FlowDefinitionSchema.safeParse({
        steps: [{ id: 'MOBILE' }, { id: 'MOBILE' }, { id: 'REVIEW' }],
      }).success,
    ).toBe(false);
    expect(
      FlowDefinitionSchema.safeParse({
        steps: [
          { id: 'MOBILE' },
          { id: 'OTP', enabledIf: { var: 'config.feature.otp' } },
          { id: 'REVIEW' },
        ],
      }).success,
    ).toBe(true);
    expect(
      FlowDefinitionSchema.safeParse({
        steps: [{ id: 'MOBILE' }, { id: 'OTP', enabledIf: { log: 1 } }, { id: 'REVIEW' }],
      }).success,
    ).toBe(false);
  });
});

describe('text pattern', () => {
  const form = (pattern: string, maxLength: number): FormDefinition =>
    FormDefinitionSchema.parse({
      consentText,
      fields: [{ key: 'code', label: 'Code', type: 'text', required: true, pattern, maxLength }],
    });

  it('is not run on an answer that is already too long', () => {
    // (a+)+ backtracks exponentially: on 40 characters it would not finish in this lifetime.
    const schema = buildCustomDataSchema(form('(a+)+', 20));
    const started = Date.now();
    const result = schema.safeParse({ code: `${'a'.repeat(39)}!` });
    expect(result.success).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    // Only the length is reported.
    expect(result.error?.issues.map((i) => i.code)).toEqual(['too_big']);
  });

  it('still applies up to the maximum length', () => {
    const schema = buildCustomDataSchema(form('[A-Z]+', 5));
    expect(schema.safeParse({ code: 'ABCDE' }).success).toBe(true);
    expect(schema.safeParse({ code: 'abcde' }).success).toBe(false);
  });
});

describe('definitionForStoredAnswers', () => {
  it('relaxes only the unchanged ID-number fields', () => {
    const form = FormDefinitionSchema.parse({
      consentText,
      fields: [
        {
          key: 'id',
          label: 'ID',
          type: 'text',
          required: true,
          sensitive: 'id_number',
          pattern: '[0-9]{12}',
        },
        { key: 'code', label: 'Code', type: 'text', required: true, pattern: '[0-9]{4}' },
      ],
    });
    const check = (keys: string[], data: Record<string, unknown>) =>
      buildCustomDataSchema(definitionForStoredAnswers(form, new Set(keys))).safeParse(data)
        .success;
    expect(check(['id', 'code'], { id: 'XXXXXXXX1234', code: '1234' })).toBe(true);
    expect(check([], { id: 'XXXXXXXX1234', code: '1234' })).toBe(false);
    expect(check(['id', 'code'], { id: 'XXXXXXXX1234', code: 'XX34' })).toBe(false);
    expect(check(['id'], { code: '1234' })).toBe(false);
  });
});
