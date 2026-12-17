/**
 * @file app.exception.ts
 * @module common/errors
 *
 * The exception type services throw for expected failures. It carries the stable error `code`
 * that the web app switches on (CONVENTIONS §3), e.g.
 * `throw new AppException(HttpStatus.LOCKED, 'ACCOUNT_LOCKED', 'Too many attempts…')`.
 * The global HttpErrorFilter turns it into `{ code, message, details? }`.
 */
import { HttpException, HttpStatus } from '@nestjs/common';
import { type ApiError, ErrorCode, type ValidationIssue } from '@entrygate/shared';

/** An expected, user-facing API error with a stable code. */
export class AppException extends HttpException {
  /**
   * @param status  - HTTP status to send.
   * @param code    - Stable UPPER_SNAKE code (see `ErrorCode` in @entrygate/shared or a
   *                  feature-specific one like `VISIT_NOT_FOUND`).
   * @param message - Plain-language message, safe to show to the end user. Never include
   *                  personal data or secrets.
   * @param details - Optional structured detail (e.g. validation issues).
   */
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super({ code, message, details } satisfies ApiError, status);
  }
}

/** 400 VALIDATION_FAILED with the list of field problems in `details`. */
export class ValidationFailedException extends AppException {
  /**
   * @param issues - One entry per invalid field.
   */
  constructor(readonly issues: ValidationIssue[]) {
    super(
      HttpStatus.BAD_REQUEST,
      ErrorCode.VALIDATION_FAILED,
      'Some fields are missing or invalid.',
      issues,
    );
  }
}
