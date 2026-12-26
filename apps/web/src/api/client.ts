/**
 * @file api/client.ts
 * @module web/api
 *
 * The one place that talks HTTP to the Entry Gate API (`/api/v1`, ROADMAP §3.1). Components never
 * call `fetch`; they use the TanStack Query hooks in this folder, which use `apiRequest`.
 *
 * Security model (SYSTEM_DESIGN §10):
 *   - The access token lives in a module variable only: never localStorage/sessionStorage, so an
 *     XSS cannot read a long-lived secret and a reload simply refreshes through the httpOnly
 *     `eg_refresh` cookie.
 *   - A 401 on an authenticated call triggers ONE refresh shared by all concurrent calls
 *     (single-flight: the refresh token rotates, so two parallel refreshes would invalidate each
 *     other), then the original call is retried once. If the refresh fails the session is lost
 *     and subscribers (AuthProvider) are told.
 *   - The same single-flight holds ACROSS TABS (refreshCoordinator.ts: Web Locks + BroadcastChannel),
 *     because all tabs share one cookie jar and two tabs refreshing with the same cookie at once
 *     would look like token theft to the server (ADR-017).
 *
 * Errors are normalised into `ApiRequestError` carrying the contract `code`; UI text is chosen
 * from the code, never from the server message (see `errorLabelKey`).
 *
 * Connection failures all have `status` 0 and one of three codes (see `isConnectionError`):
 *   - `OFFLINE`: the browser knows it has no network. Nothing is sent, so nothing was saved.
 *   - `TIMEOUT`: no answer within the time limit. The request may or may not have reached the server.
 *   - `NETWORK_ERROR`: the request failed in transport (server down, connection dropped mid-way).
 * Requests never hang forever: every call has a time limit (`timeoutMs`).
 */
import type { AuthTokenResponse } from '@entrygate/shared';
import { validateResponse } from './contracts';
import { isLogoutPending } from './pendingLogout';
import { createRefreshCoordinator } from './refreshCoordinator';

/** Base path of the versioned API; the dev server and `vite preview` proxy it to :4100. */
export const API_BASE = '/api/v1';

/** An API or network failure with the machine-readable contract code. */
export class ApiRequestError extends Error {
  /** HTTP status, or 0 when the server could not be reached. */
  readonly status: number;
  /** Contract error code, e.g. `INVALID_CREDENTIALS`; `OFFLINE`, `TIMEOUT`, `NETWORK_ERROR` for connection failures. */
  readonly code: string;
  /** Optional structured detail (validation issues). */
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// ---- access token (memory only) ----------------------------------------------------------

let accessToken: string | null = null;

/** In-memory access token store. Deliberately not persisted anywhere. */
export const tokenStore = {
  /** Current access token, or null when logged out. */
  get: (): string | null => accessToken,
  /** Stores a new access token. */
  set: (token: string): void => {
    accessToken = token;
  },
  /** Forgets the token (logout, failed refresh). */
  clear: (): void => {
    accessToken = null;
  },
};

// ---- pluggable fetch (mock mode and tests) -----------------------------------------------

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

let fetchImpl: FetchFn = (input, init) => fetch(input, init);

/**
 * Replaces the transport. Used by the dev-only mock API and by tests; production code never
 * calls it (the only caller outside tests is behind `import.meta.env.DEV` in main.tsx).
 *
 * @param impl - A fetch-compatible function, or `null` to restore the browser's fetch.
 */
export function setFetchImplementation(impl: FetchFn | null): void {
  fetchImpl = impl ?? ((input, init) => fetch(input, init));
}

// ---- session-lost notification -----------------------------------------------------------

const sessionLostListeners = new Set<() => void>();

/**
 * Subscribes to "the refresh failed, the user must log in again".
 *
 * @returns An unsubscribe function.
 */
export function onSessionLost(listener: () => void): () => void {
  sessionLostListeners.add(listener);
  return () => sessionLostListeners.delete(listener);
}

// ---- the user this tab shows ---------------------------------------------------------------

/**
 * Whose session this tab shows, so that a refresh can tell when the shared cookie has passed to
 * somebody else (a sign-in in another tab).
 */
export const sessionOwner = {
  /** The signed-in user (set by AuthProvider), or null when signed out. */
  id: null as string | null,
  /** Everything on screen belongs to the previous user: start the tab again. */
  changed: (): void => window.location.reload(),
};

// ---- gate-rejected notification ----------------------------------------------------------

const gateRejectedListeners = new Set<() => void>();

/**
 * Subscribes to "the server refused the gate this device sent" (403 GATE_NOT_ALLOWED on a
 * request carrying `x-gate-id`): the saved gate was deleted (e.g. after a demo reseed) or is not
 * at one of the user's sites. `api/gate.ts` forgets the saved gate then, so later requests and the
 * live stream recover by themselves on every screen, not only where the gate picker is shown.
 *
 * @returns An unsubscribe function.
 */
export function onGateRejected(listener: () => void): () => void {
  gateRejectedListeners.add(listener);
  return () => gateRejectedListeners.delete(listener);
}

// ---- requests ----------------------------------------------------------------------------

/** Options of {@link apiRequest}. */
export interface ApiRequestOptions {
  /** HTTP method; default GET. */
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON body, or a FormData for multipart uploads (the browser sets the boundary header). */
  body?: unknown;
  /** Extra request headers, e.g. `x-gate-id` on check-in. */
  headers?: Record<string, string>;
  /** 'blob' returns the raw response body (photos, Excel export) instead of parsing JSON. */
  responseType?: 'json' | 'blob';
  /** Send the Bearer token and refresh on 401. Default true; login/refresh calls pass false. */
  auth?: boolean;
  /** Dev/test only: shared schema to validate the response against (see contracts.ts). */
  validate?: 'AuthTokenResponseSchema' | 'AuthUserSchema';
  /** Abort signal from TanStack Query. */
  signal?: AbortSignal;
  /** Time limit for the response headers, in ms; default {@link DEFAULT_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Called with the response headers of a successful call (e.g. `Content-Disposition` of a download). */
  onHeaders?: (headers: Headers) => void;
  /**
   * Treat `304 Not Modified` as success and resolve with `undefined` (conditional GETs such as the
   * config snapshot, which sends `If-None-Match` itself). Without it a 304 is an error.
   */
  allowNotModified?: boolean;
}

/**
 * Default time limit for a request to get its response headers. Long jobs (CSV import, exports)
 * pass a larger `timeoutMs`; the nginx proxy limits are in deploy/vps/nginx/entrygate-site.conf.tmpl.
 */
export const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * True for failures where no real answer came from the server: the device is offline, the server
 * is unreachable or it did not answer in time. Screens show a connection message for these and
 * the startup check offers a retry instead of the login form.
 *
 * @param error - Anything thrown by an API call.
 * @returns True for `OFFLINE`, `TIMEOUT` and `NETWORK_ERROR`.
 */
export function isConnectionError(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && error.status === 0;
}

/**
 * Sends one HTTP request. Fails fast when the browser reports no network, so a check-in is never
 * left pending with no message. The time limit and the caller's cancel signal both abort the fetch.
 *
 * @param path - Path below `/api/v1`.
 * @param opts - Request options.
 * @returns The raw response (its body is still unread).
 * @throws ApiRequestError with status 0 and code OFFLINE, TIMEOUT or NETWORK_ERROR; the caller's
 *   AbortError is rethrown unchanged when the caller cancelled.
 */
async function send(path: string, opts: ApiRequestOptions): Promise<Response> {
  // navigator.onLine is only a hint (Wi-Fi without internet still says "online"), but "offline" is
  // reliable: nothing can leave the device, so do not even try.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ApiRequestError(0, 'OFFLINE', 'The device is offline');
  }

  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  const headers: Record<string, string> = {
    Accept: opts.responseType === 'blob' ? '*/*' : 'application/json',
    ...opts.headers,
  };
  if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  const token = accessToken;
  if (opts.auth !== false && token) headers['Authorization'] = `Bearer ${token}`;

  // One controller for both the time limit and the caller's cancel signal, so a hung connection
  // cannot keep a spinner (or a check-in button) busy forever.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forwardCancel = (): void => controller.abort();
  opts.signal?.addEventListener('abort', forwardCancel, { once: true });

  try {
    return await fetchImpl(`${API_BASE}${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body:
        opts.body === undefined
          ? undefined
          : isForm
            ? (opts.body as FormData)
            : JSON.stringify(opts.body),
      // Same-origin (proxy) so the httpOnly refresh cookie is sent and set.
      credentials: 'same-origin',
      signal: controller.signal,
    });
  } catch (cause) {
    // The caller (TanStack Query) cancelled: let it see its own AbortError, not a network error.
    if (opts.signal?.aborted) throw cause;
    if (timedOut) throw new ApiRequestError(0, 'TIMEOUT', 'The server did not answer in time');
    throw new ApiRequestError(0, 'NETWORK_ERROR', 'Cannot reach the server');
  } finally {
    // Cleared once headers arrive: the body of a download is read without a time limit.
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', forwardCancel);
  }
}

/** Reads the contract error body `{ code, message, details? }`; anything else becomes a generic error. */
async function toError(response: Response): Promise<ApiRequestError> {
  try {
    const body = (await response.json()) as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
    };
    if (typeof body.code === 'string' && body.code.length > 0) {
      const message = typeof body.message === 'string' ? body.message : body.code;
      return new ApiRequestError(response.status, body.code, message, body.details);
    }
  } catch {
    // Not JSON (e.g. a proxy error page): fall through to the generic mapping.
  }
  const code = response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'UNKNOWN';
  return new ApiRequestError(response.status, code, response.statusText || 'Request failed');
}

let refreshing: Promise<AuthTokenResponse> | null = null;

/** Cross-tab coordination of the refresh (one instance per tab). */
export const refreshCoordinator = createRefreshCoordinator();

/** The real `POST /auth/refresh` call. */
function requestRefresh(): Promise<AuthTokenResponse> {
  // Signed out here, but the server has not heard yet: the cookie must not bring the session back.
  if (isLogoutPending()) return Promise.reject(new ApiRequestError(401, 'UNAUTHENTICATED', ''));
  return apiRequest<AuthTokenResponse>('/auth/refresh', {
    method: 'POST',
    auth: false,
    validate: 'AuthTokenResponseSchema',
  });
}

/**
 * Exchanges the refresh cookie for a new access token. Single-flight inside this tab (concurrent
 * callers share one request) and across tabs (only one tab refreshes at a time and the others
 * reuse its result), because the refresh token rotates and a reused one revokes the session.
 *
 * @returns The new session (token + user).
 * @throws ApiRequestError when there is no valid refresh cookie (401) or the server is unreachable.
 */
export function refreshSession(): Promise<AuthTokenResponse> {
  refreshing ??= (async () => {
    try {
      // The token this tab used when it got the 401: another tab's result must not be that one.
      const session = await refreshCoordinator.refresh(requestRefresh, {
        rejectedToken: tokenStore.get(),
      });
      // The cookie now belongs to somebody else (a sign-in in another tab). This tab still shows
      // the previous user, so it must not act with the new token: no retry, the app reloads.
      if (sessionOwner.id && session.user.id !== sessionOwner.id) {
        tokenStore.clear();
        sessionOwner.changed();
        throw new ApiRequestError(409, 'SESSION_USER_CHANGED', '');
      }
      tokenStore.set(session.accessToken);
      return session;
    } catch (error) {
      // Forget the token only when the server said there is no session. A network error or 5xx
      // says nothing about the session, so the token stays and the next request tries again.
      if (error instanceof ApiRequestError && error.status === 401) tokenStore.clear();
      throw error;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Calls the API and returns the parsed JSON body.
 *
 * @param path - Path below `/api/v1`, e.g. `/me`.
 * @param opts - See {@link ApiRequestOptions}.
 * @returns The response body, typed by the caller; `undefined` for 204.
 * @throws ApiRequestError for non-2xx responses and network failures.
 * @sideeffect On 401 (authenticated calls) performs one shared refresh and retries once; if that
 *   fails, clears the token and notifies `onSessionLost` subscribers.
 */
export async function apiRequest<T = unknown>(
  path: string,
  opts: ApiRequestOptions = {},
): Promise<T> {
  let response = await send(path, opts);

  if (response.status === 401 && opts.auth !== false) {
    try {
      await refreshSession();
    } catch (refreshError) {
      // Only a definite "no valid session" ends the session. A network blip must not log a guard
      // out in the middle of a shift (SYSTEM_DESIGN §9.1 "no surprise logouts").
      if (refreshError instanceof ApiRequestError && refreshError.status === 401) {
        sessionLostListeners.forEach((listener) => listener());
      }
      throw await toError(response);
    }
    response = await send(path, opts);
  }

  if (response.status === 304 && opts.allowNotModified) return undefined as T;
  if (!response.ok) {
    const error = await toError(response);
    if (error.code === 'GATE_NOT_ALLOWED' && opts.headers?.['x-gate-id']) {
      gateRejectedListeners.forEach((listener) => listener());
    }
    throw error;
  }
  opts.onHeaders?.(response.headers);
  if (response.status === 204) return undefined as T;

  if (opts.responseType === 'blob') return (await response.blob()) as T;
  const json = (await response.json()) as T;
  return opts.validate ? validateResponse(opts.validate, json) : json;
}
