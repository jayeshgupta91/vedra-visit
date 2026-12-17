/**
 * @file contracts/health.ts
 * @module shared/contracts
 *
 * Response of `GET /api/v1/health` (ROADMAP §3.1). Used by uptime checks, PM2/nginx probes and
 * the web app's "server unreachable" banner. It reveals nothing about the deployment beyond
 * whether the API and its database answer.
 */
import { z } from 'zod';

/** Body of `GET /health`. 200 when everything is `ok`, 503 otherwise. */
export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'error']),
  db: z.enum(['ok', 'error']),
});
/** Body of `GET /health`. */
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
