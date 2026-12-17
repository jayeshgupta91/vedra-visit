/**
 * @file http-error.filter.spec.ts
 * @module common/errors
 *
 * Tests that every kind of thrown value maps to the `{ code, message, details? }` contract and
 * that unexpected errors never leak their internal message to the client.
 */
import { ForbiddenException, HttpStatus, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AppException, ValidationFailedException } from './app.exception.js';
import { toApiError } from './http-error.filter.js';

describe('toApiError', () => {
  it('passes AppException code, message and details through', () => {
    const { status, body } = toApiError(
      new AppException(HttpStatus.LOCKED, 'ACCOUNT_LOCKED', 'Try again in 15 minutes.', {
        retryAfter: 900,
      }),
    );
    expect(status).toBe(423);
    expect(body).toEqual({
      code: 'ACCOUNT_LOCKED',
      message: 'Try again in 15 minutes.',
      details: { retryAfter: 900 },
    });
  });

  it('omits details when there are none', () => {
    const { body } = toApiError(
      new AppException(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Wrong.'),
    );
    expect(body).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Wrong.' });
  });

  it('maps validation failures to 400 VALIDATION_FAILED with issues', () => {
    const { status, body } = toApiError(
      new ValidationFailedException([{ path: 'email', message: 'Enter a valid email address' }]),
    );
    expect(status).toBe(400);
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(body.details).toEqual([{ path: 'email', message: 'Enter a valid email address' }]);
  });

  it('derives codes for plain Nest exceptions', () => {
    expect(toApiError(new NotFoundException('Cannot GET /api/v1/nope')).body.code).toBe(
      'NOT_FOUND',
    );
    const forbidden = toApiError(new ForbiddenException());
    expect(forbidden).toEqual({
      status: 403,
      body: { code: 'FORBIDDEN', message: 'You do not have permission to do this.' },
    });
  });

  it('keeps body-parser client errors as 4xx', () => {
    const parseError = Object.assign(new SyntaxError('Unexpected token } in JSON'), {
      status: 400,
      expose: true,
    });
    expect(toApiError(parseError)).toEqual({
      status: 400,
      body: { code: 'BAD_REQUEST', message: 'Unexpected token } in JSON' },
    });
  });

  it('hides the message of unexpected errors', () => {
    const { status, body } = toApiError(new Error('relation "users" does not exist'));
    expect(status).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.message).not.toContain('relation');
  });
});
