/**
 * @file zod-validation.pipe.spec.ts
 * @module common/validation
 *
 * Tests the global Zod pipe: DTO classes are parsed (with transforms applied and unknown keys
 * stripped), failures become VALIDATION_FAILED, and arguments without a schema pass through.
 */
import type { ArgumentMetadata } from '@nestjs/common';
import { LoginRequestSchema } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ValidationFailedException } from '../errors/app.exception.js';
import { ZodValidationPipe, createZodDto } from './zod-validation.pipe.js';

class LoginDto extends createZodDto(LoginRequestSchema) {}

const body = (metatype?: ArgumentMetadata['metatype']): ArgumentMetadata => ({
  type: 'body',
  metatype,
});

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe();

  it('parses a DTO body with the shared schema and strips unknown keys', () => {
    const out = pipe.transform(
      { email: ' Admin@Demo.test ', password: 'pw', isAdmin: true },
      body(LoginDto),
    );
    expect(out).toEqual({ login: 'admin@demo.test', password: 'pw' });
  });

  it('throws VALIDATION_FAILED with field paths', () => {
    try {
      pipe.transform({ email: 'x' }, body(LoginDto));
      expect.unreachable('pipe should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationFailedException);
      expect((err as ValidationFailedException).issues.map((i) => i.path)).toEqual([
        'login',
        'password',
      ]);
    }
  });

  it('passes through arguments without a schema', () => {
    expect(pipe.transform('abc', body(String))).toBe('abc');
    expect(pipe.transform({ a: 1 }, body())).toEqual({ a: 1 });
  });

  it('uses an explicit schema when given one', () => {
    const limitPipe = new ZodValidationPipe(z.object({ limit: z.coerce.number().max(100) }));
    expect(limitPipe.transform({ limit: '20' }, { type: 'query' })).toEqual({ limit: 20 });
    expect(() => limitPipe.transform({ limit: '500' }, { type: 'query' })).toThrow(
      ValidationFailedException,
    );
  });
});
