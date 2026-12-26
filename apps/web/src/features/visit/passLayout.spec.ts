/**
 * @file features/visit/passLayout.spec.ts
 * @module web/features/visit
 *
 * The layout rule shared by the printed pass, the PDF and the designer's preview (ADR-066).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BADGE_DEFINITION, type BadgeBlock } from '@entrygate/shared';
import { answerReader, passColors, planPass } from './passLayout';

const plan = (blocks: BadgeBlock[], signatures = false) =>
  planPass({ blocks }, answerReader({ company: 'Acme', vip: true }, 'Yes', 'No'), signatures);

describe('planPass', () => {
  it('lays the standard template out as the pass always looked', () => {
    const sections = planPass(DEFAULT_BADGE_DEFINITION, () => '', true);
    expect(sections.map((s) => s.kind)).toEqual([
      'band',
      'logo',
      'hero',
      'facts',
      'signatures',
      'org',
    ]);
    // No company given: no empty line.
    expect(sections[2]).toMatchObject({ beside: [{ kind: 'name' }, { kind: 'host' }] });
    expect(sections[3]).toMatchObject({
      facts: [{ kind: 'validity' }, { kind: 'badgeNo' }],
      qr: 1,
    });
    expect(sections[5]).toMatchObject({ footer: true });
  });

  it('keeps the order: a name above the photo is not moved beside it', () => {
    expect(plan([{ type: 'NAME' }, { type: 'PHOTO', size: 'S' }, { type: 'COMPANY' }])).toEqual([
      { kind: 'line', line: { kind: 'name', scale: 1, text: '' } },
      { kind: 'hero', scale: 0.8, beside: [{ kind: 'company', scale: 1, text: 'Acme' }] },
    ]);
  });

  it('closes with the signatures when there is no footer, and prints every QR code', () => {
    const sections = plan([{ type: 'ORG_NAME' }, { type: 'QR' }, { type: 'QR', size: 'L' }], true);
    expect(sections[0]).toMatchObject({ kind: 'org', footer: false });
    expect(sections.filter((s) => s.kind === 'facts')).toHaveLength(2);
    expect(sections.at(-1)?.kind).toBe('signatures');
  });

  it('prints any form answer in a company block', () => {
    expect(plan([{ type: 'COMPANY', field: 'vip' }])).toMatchObject([{ line: { text: 'Yes' } }]);
    expect(plan([{ type: 'COMPANY', field: 'unknown' }])).toEqual([]);
  });
});

describe('passColors', () => {
  it('uses the visitor type colour until an accent is chosen', () => {
    expect(passColors({ blocks: [] }, '#123456').band).toBe('#123456');
    expect(passColors({ blocks: [], colors: { accent: '#abcdef' } }, '#123456').band).toBe(
      '#abcdef',
    );
  });
});
