/**
 * @file app.setup.ts
 * @module app
 *
 * HTTP-level setup shared by `main.ts` and the integration tests (so tests exercise exactly the
 * production middleware stack): the `/api/v1` prefix, security headers, cookies, CORS and
 * graceful shutdown. Validation and error formatting are registered in CommonModule.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { AppEnv } from './common/config/env.js';

/** Global route prefix of every endpoint (CONVENTIONS §3). */
export const API_PREFIX = 'api/v1';

/** Largest accepted JSON request body (employee CSV import, ADR-027). */
export const JSON_BODY_LIMIT = '3mb';

/**
 * Applies the global HTTP configuration to a created (not yet listening) Nest app.
 *
 * @param app - The Nest Express application.
 * @param env - Validated environment (WEB_ORIGIN for CORS).
 * @returns The same app, for chaining.
 */
export function configureApp(app: NestExpressApplication, env: AppEnv): NestExpressApplication {
  app.setGlobalPrefix(API_PREFIX);
  // In production nginx runs on the same host and forwards the client address. Trusting only
  // loopback proxies makes `req.ip` the real client (needed for the login rate limit and the
  // audit IP) while a remote caller still cannot spoof it with X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  // The RequestContext middleware is NOT registered here but in CommonModule.configure():
  // Nest module middleware runs after body parsing. Express' body-parser resumes the chain
  // from a stream callback, which would drop an AsyncLocalStorage context opened before it.
  // Default helmet headers (HSTS, nosniff, frame-ancestors…). The API serves JSON only; the
  // web app's CSP is set where its HTML is served (Vite in dev, nginx in production).
  app.use(helmet());
  // JSON bodies up to 3 MB (express default: 100 KB). The employee CSV import sends up to 2000
  // rows as JSON in one request (~0.5 MB typical; the web accepts CSV files up to 2 MB, and JSON
  // repeats the column names per cell), because the contract applies all rows in one
  // transaction. Registering the parser here makes Nest skip its default 100 KB one (same
  // middleware name). Photos are multipart uploads with their own limit (files module).
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  // Needed to read the httpOnly `eg_refresh` cookie on /auth/refresh (ROADMAP §3.1).
  app.use(cookieParser());
  // Exactly one allowed origin, with credentials, because the refresh cookie must be sent.
  // A wildcard origin would let any site make credentialed calls (SYSTEM_DESIGN §10).
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true });
  // Hide the framework banner header (helmet removes X-Powered-By too; this is belt and braces).
  app.disable('x-powered-by');
  // Closes the DB pool and stops jobs cleanly on SIGINT/SIGTERM (PM2 restarts, Ctrl+C).
  app.enableShutdownHooks();
  return app;
}
