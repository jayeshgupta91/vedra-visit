/**
 * @file http-error.filter.ts
 * @module common/errors
 *
 * Global exception filter: every error leaves the API as `{ code, message, details? }`
 * (CONVENTIONS §3, ROADMAP §3.1), whatever threw it:
 *   - AppException            → its own status/code/message/details;
 *   - other Nest HttpException → status kept, code derived from the status;
 *   - body-parser errors       → their 4xx status (e.g. malformed JSON → 400 BAD_REQUEST);
 *   - anything else           → 500 INTERNAL_ERROR with a generic message. The real error is
 *     logged server-side only, so stack traces and SQL never reach the client.
 *
 * The 5xx log line itself carries no personal data (SECURITY_PLAN A10): a Prisma request error
 * is logged as its code, model and target columns only (its message can quote the duplicate
 * mobile or email), and every other message and stack goes through {@link redactLogText}.
 *
 * A refused write (4xx other than 401 on POST/PUT/PATCH/DELETE) gets one WARN line too
 * ({@link refusalLogLine}): route pattern, status, code, role and request id. A refused check-in
 * is not audited (nothing changed), so without it a guard's failed check-in cannot be traced
 * (production 2026-12-19: two 404s on `POST /visits`, cause unknown). Never the raw URL, the
 * body or the message: they can hold a mobile number or a name.
 */
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type ApiError, ErrorCode } from '@entrygate/shared';
import { RequestContext } from '../context/request-context.js';
import { redactLogText } from '../privacy/pii.js';
import { AppException } from './app.exception.js';

/** Default code for each HTTP status that has no explicit AppException code. */
const CODE_BY_STATUS: Readonly<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.LOCKED]: ErrorCode.ACCOUNT_LOCKED,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

/** Plain-language messages for statuses where Nest's default text is too technical. */
const MESSAGE_BY_STATUS: Readonly<Record<number, string>> = {
  [HttpStatus.UNAUTHORIZED]: 'Please sign in again.',
  [HttpStatus.FORBIDDEN]: 'You do not have permission to do this.',
  [HttpStatus.TOO_MANY_REQUESTS]: 'Too many attempts. Please wait a moment and try again.',
};

/** Shape of errors thrown by Express middleware such as body-parser (`http-errors`). */
interface ExpressHttpError {
  status: number;
  expose?: boolean;
  message: string;
}

function isExpressHttpError(e: unknown): e is ExpressHttpError {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { status?: unknown }).status === 'number' &&
    typeof (e as { message?: unknown }).message === 'string'
  );
}

/**
 * Maps any thrown value to an HTTP status and an `ApiError` body. Pure, so it is unit-tested
 * without an HTTP server.
 *
 * @param exception - Whatever was thrown.
 * @returns The status to send and the response body.
 */
export function toApiError(exception: unknown): { status: number; body: ApiError } {
  if (exception instanceof AppException) {
    const body: ApiError = { code: exception.code, message: exception.message };
    if (exception.details !== undefined) body.details = exception.details;
    return { status: exception.getStatus(), body };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return {
      status,
      body: {
        code:
          CODE_BY_STATUS[status] ??
          (status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST),
        message: MESSAGE_BY_STATUS[status] ?? exception.message,
      },
    };
  }
  // body-parser marks client errors with `expose: true`; only those messages are safe to echo.
  if (isExpressHttpError(exception) && exception.status >= 400 && exception.status < 500) {
    return {
      status: exception.status,
      body: {
        code: CODE_BY_STATUS[exception.status] ?? ErrorCode.BAD_REQUEST,
        message: exception.expose ? exception.message : 'The request could not be processed.',
      },
    };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: { code: ErrorCode.INTERNAL_ERROR, message: 'Something went wrong. Please try again.' },
  };
}

/** The fields of a Prisma known-request error that are safe to log (no values). */
interface PrismaRequestError {
  name: string;
  code: string;
  meta?: { modelName?: unknown; target?: unknown };
}

function isPrismaRequestError(e: unknown): e is PrismaRequestError {
  return (
    e instanceof Error &&
    e.name === 'PrismaClientKnownRequestError' &&
    typeof (e as { code?: unknown }).code === 'string'
  );
}

/**
 * The server-side log line of an unexpected error, without personal data (A10).
 *
 * @param exception - Whatever was thrown.
 * @returns The message and (redacted) stack to log.
 */
export function errorLogLine(exception: unknown): { message: string; stack?: string } {
  if (isPrismaRequestError(exception)) {
    const target = exception.meta?.target;
    const model = exception.meta?.modelName;
    // Code + model + constraint columns tell us what failed; the message is not logged at all.
    return {
      message:
        `Prisma ${exception.code}` +
        (typeof model === 'string' ? ` on ${model}` : '') +
        (Array.isArray(target) || typeof target === 'string' ? ` (target: ${String(target)})` : ''),
    };
  }
  const err = exception instanceof Error ? exception : new Error(String(exception));
  return {
    message: redactLogText(err.message),
    ...(err.stack ? { stack: redactLogText(err.stack) } : {}),
  };
}

/** Methods whose refusals are logged: they try to change something. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The WARN line for a refused write, or null when the refusal is not logged (reads, 401s, 5xx).
 * Pure, so it is unit-tested without HTTP. No personal data: the route PATTERN (`/visits/:id`),
 * never the URL with its values or query; the error code, never the message.
 *
 * @param req    - The method, and the matched route if any (`baseUrl` + `route.path`).
 * @param status - Response status.
 * @param code   - Contract error code.
 * @param ctx    - Role and request id of the current request, when known.
 * @returns The line to log, or null.
 */
export function refusalLogLine(
  req: { method: string; baseUrl?: string; route?: { path?: unknown } },
  status: number,
  code: string,
  ctx?: { roleCode?: string | null; requestId?: string },
): string | null {
  if (status < 400 || status >= 500 || status === 401 || !WRITE_METHODS.has(req.method)) {
    return null;
  }
  const route =
    typeof req.route?.path === 'string' ? `${req.baseUrl ?? ''}${req.route.path}` : '(no route)';
  return (
    `Refused ${req.method} ${route} -> ${status} ${code}` +
    ` (role ${ctx?.roleCode ?? '-'}, request ${ctx?.requestId ?? '-'})`
  );
}

/** Global filter that writes every HTTP error in the standard `{ code, message, details? }` shape. */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpError');

  /**
   * Sends the mapped error. 5xx errors are logged with their stack; the request body is never
   * logged because it may contain personal data (CLAUDE.md rule 5).
   */
  catch(exception: unknown, host: ArgumentsHost): void {
    // Only HTTP is served today; SSE and other contexts get Nest's default handling.
    if (host.getType() !== 'http') throw exception;
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = toApiError(exception);
    if (status >= 500) {
      const line = errorLogLine(exception);
      this.logger.error(line.message, line.stack);
    } else {
      const ctx = RequestContext.current();
      const refusal = refusalLogLine(host.switchToHttp().getRequest<Request>(), status, body.code, {
        roleCode: ctx?.principal?.roleCode ?? null,
        ...(ctx ? { requestId: ctx.requestId } : {}),
      });
      if (refusal) this.logger.warn(refusal);
    }
    if (res.headersSent) return;
    // 429/503 refusals carry `details.retryAfterSeconds`; also send the standard header that
    // clients and proxies understand (guards that set it themselves are not overridden).
    const retry = (body.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
    if (
      (status === 429 || status === 503) &&
      typeof retry === 'number' &&
      !res.getHeader('Retry-After')
    ) {
      res.setHeader('Retry-After', String(retry));
    }
    res.status(status).json(body);
  }
}
