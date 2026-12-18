/**
 * @file studio-common.ts
 * @module config-studio
 *
 * Small helpers shared by the Config Studio services (forms, flows, badges, lookups, labels,
 * rollback): error construction, unique-violation detection and "did anything change" checks.
 */
import { HttpStatus } from '@nestjs/common';
import { canonicalJson } from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { AppException } from '../../common/errors/app.exception.js';

/**
 * True for a unique-constraint violation (duplicate code/name, second active flow per scope).
 *
 * @param err - Any error.
 * @returns Whether it is Prisma P2002.
 */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * Structural equality of two JSON values (key order ignored).
 *
 * @returns true when both serialise to the same canonical JSON.
 */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

/** 404 with a code. */
export function notFound(code: string, message: string): AppException {
  return new AppException(HttpStatus.NOT_FOUND, code, message);
}

/** 409 with a code. */
export function conflict(code: string, message: string, details?: Record<string, unknown>): AppException {
  return new AppException(HttpStatus.CONFLICT, code, message, details);
}

/** 400 with a code. */
export function badRequest(code: string, message: string): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, code, message);
}

/** Options a rollback passes to a service's restore method. */
export interface RollbackOptions {
  /** The history row being restored. */
  rollbackOfId: string;
  /** Mandatory reason (≥ 5 characters, DB CHECK). */
  reason: string;
}
