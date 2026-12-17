/**
 * @file request-context.middleware.ts
 * @module common/context
 *
 * Express middleware that opens a {@link RequestContext} for every HTTP request. Registered as
 * Nest module middleware in `CommonModule.configure()` for all routes, so guards, pipes,
 * controllers, services and the error filter all run inside the context. (Not via `app.use`:
 * it must run after body-parser, which resumes the chain from a stream callback and would lose
 * an AsyncLocalStorage context opened before it.)
 *
 * Header values are client-controlled, so they are only format-checked here: a bad request id
 * is replaced, a bad device id or gate id is dropped. The gate id is checked against the
 * database by `JwtAuthGuard` before it is trusted.
 */
import type { NextFunction, Request, Response } from 'express';
import { v7 as uuidv7 } from 'uuid';
import { RequestContext, createContextStore } from './request-context.js';

/** Header that carries (and echoes) the correlation id. */
export const REQUEST_ID_HEADER = 'x-request-id';
/** Header with the installed PWA's device id. */
export const DEVICE_ID_HEADER = 'x-device-id';
/** Header with the gate a guard device is posted at. */
export const GATE_ID_HEADER = 'x-gate-id';

// Conservative token syntax: enough for UUIDs and typical tracing ids, nothing that could
// smuggle control characters or huge values into logs and audit rows.
const TOKEN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** User agents are stored in audit rows; cap them so one request can't bloat the table. */
const MAX_USER_AGENT = 512;

/**
 * Reads a single header value (Express gives arrays for repeated headers; we take none then).
 *
 * @param req  - The request.
 * @param name - Lower-case header name.
 * @returns The value, or null when absent or repeated.
 */
function singleHeader(req: Request, name: string): string | null {
  const value = req.headers[name];
  return typeof value === 'string' ? value : null;
}

/**
 * Creates the request context and runs the rest of the request inside it.
 *
 * @param req  - Express request.
 * @param res  - Express response; gets the `x-request-id` header.
 * @param next - Continues the middleware chain inside the context.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incomingId = singleHeader(req, REQUEST_ID_HEADER);
  const requestId = incomingId && TOKEN_RE.test(incomingId) ? incomingId : uuidv7();
  const deviceId = singleHeader(req, DEVICE_ID_HEADER);
  const gateId = singleHeader(req, GATE_ID_HEADER);
  const userAgent = singleHeader(req, 'user-agent');

  const store = createContextStore({
    requestId,
    // `req.ip` honours the `trust proxy` setting (loopback only, see app.setup.ts).
    ip: req.ip ?? null,
    userAgent: userAgent ? userAgent.slice(0, MAX_USER_AGENT) : null,
    deviceId: deviceId && TOKEN_RE.test(deviceId) ? deviceId : null,
    // Lower-cased: Postgres returns uuids in lower case, and the audit hash must match.
    requestedGateId: gateId && UUID_RE.test(gateId) ? gateId.toLowerCase() : null,
  });
  res.setHeader(REQUEST_ID_HEADER, requestId);
  RequestContext.run(store, () => next());
}
