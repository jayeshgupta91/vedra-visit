/**
 * @file features/studio/badgeModel.spec.ts
 * @module web/features/studio
 *
 * Badge designer model: block editing, validation with the shared schema and the sample badge
 * number made with the tenant's pattern (an invalid pattern falls back to the default).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BADGE_DEFINITION } from '@entrygate/shared';
import {
  addBlock,
  moveBlock,
  removeBlock,
  sampleBadgeNumber,
  sameBadge,
  updateBlock,
  validateBadge,
} from './badgeModel';

const body = {
  name: 'Standard',
  paper: 'THERMAL_80' as const,
  copies: 1,
  definition: DEFAULT_BADGE_DEFINITION,
};

describe('badge blocks', () => {
  it('adds, moves and removes blocks', () => {
    const blocks = DEFAULT_BADGE_DEFINITION.blocks;
    expect(addBlock(blocks, 'TEXT').at(-1)).toEqual({ type: 'TEXT', text: 'Text', size: 'M' });
    expect(moveBlock(blocks, 0, -1)).toEqual(blocks);
    expect(moveBlock(blocks, 0, 1)[0]?.type).toBe('PHOTO');
    expect(removeBlock(blocks, 0)[0]?.type).toBe('PHOTO');
  });

  it('drops options that do not belong to the block type', () => {
    const blocks = [{ type: 'TEXT' as const, text: 'Hi' }];
    expect(updateBlock(blocks, 0, { type: 'NAME' })[0]).toEqual({ type: 'NAME' });
  });
});

describe('validateBadge', () => {
  it('accepts a good template and explains a bad one', () => {
    expect(validateBadge(body).ok).toBe(true);
    const bad = validateBadge({ ...body, name: '', copies: 9 });
    expect(bad.ok).toBe(false);
    expect(validateBadge({ ...body, definition: { blocks: [{ type: 'TEXT' }] } }).ok).toBe(false);
    expect(sameBadge(body, { ...body })).toBe(true);
    expect(sameBadge(body, { ...body, copies: 2 })).toBe(false);
  });
});

describe('sampleBadgeNumber', () => {
  const day = new Date('2026-12-18T10:00:00Z');
  it('fills the pattern like the API does', () => {
    expect(sampleBadgeNumber('{SITE}-{YYMMDD}-{SEQ:4}', day)).toBe('HQ-261218-0007');
    expect(sampleBadgeNumber('{SITE}/{YYYY}{MM}{DD}/{SEQ:5}', day)).toBe('HQ/20261218/00007');
  });
  it('falls back to the default pattern when the pattern is invalid', () => {
    expect(sampleBadgeNumber('nonsense', day)).toBe('HQ-261218-0007');
  });
});
