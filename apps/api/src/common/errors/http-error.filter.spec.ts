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
import { Prisma } from '../../generated/prisma/client.js';
import { errorLogLine, refusalLogLine, toApiError } from './http-error.filter.js';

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

describe('errorLogLine (SECURITY_PLAN A10)', () => {
  it('logs a Prisma request error as code, model and target only', () => {
    const err = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed: phone 9876543210 for asha@example.com',
      {
        code: 'P2002',
        clientVersion: 'test',
        meta: { modelName: 'User', target: ['tenant_id', 'phone'] },
      },
    );
    const line = errorLogLine(err);
    expect(line.message).toBe('Prisma P2002 on User (target: tenant_id,phone)');
    expect(line.stack).toBeUndefined();
  });

  it('redacts personal data from other errors and their stack', () => {
    const line = errorLogLine(new Error('lookup failed for 9876543210 / asha@example.com'));
    expect(line.message).toBe('lookup failed for [number] / [email]');
    expect(line.stack).toBeDefined();
    expect(line.stack).not.toContain('9876543210');
    expect(line.stack).not.toContain('asha@example.com');
  });
});

describe('refusalLogLine', () => {
  const ctx = { roleCode: 'GUARD', requestId: 'req-1' };

  it('describes a refused check-in by route pattern and code (production 2026-12-19)', () => {
    expect(
      refusalLogLine(
        { method: 'POST', baseUrl: '', route: { path: '/api/v1/visits' } },
        404,
        'HOST_NOT_FOUND',
        ctx,
      ),
    ).toBe('Refused POST /api/v1/visits -> 404 HOST_NOT_FOUND (role GUARD, request req-1)');
  });

  it('uses the pattern, never the values of the URL', () => {
    const line = refusalLogLine(
      { method: 'POST', route: { path: '/api/v1/visits/:id/checkout' } },
      409,
      'VISIT_ALREADY_CHECKED_OUT',
    );
    expect(line).toBe(
      'Refused POST /api/v1/visits/:id/checkout -> 409 VISIT_ALREADY_CHECKED_OUT (role -, request -)',
    );
  });

  it('says "(no route)" for an unknown path instead of echoing it', () => {
    expect(refusalLogLine({ method: 'DELETE' }, 404, 'NOT_FOUND', ctx)).toContain('(no route)');
  });

  it('logs nothing for reads, 401s, successes and 5xx', () => {
    const route = { path: '/api/v1/visits' };
    expect(refusalLogLine({ method: 'GET', route }, 404, 'NOT_FOUND', ctx)).toBeNull();
    expect(refusalLogLine({ method: 'POST', route }, 401, 'UNAUTHENTICATED', ctx)).toBeNull();
    expect(refusalLogLine({ method: 'POST', route }, 201, 'OK', ctx)).toBeNull();
    expect(refusalLogLine({ method: 'POST', route }, 500, 'INTERNAL_ERROR', ctx)).toBeNull();
  });
});
