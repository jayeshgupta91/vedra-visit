/**
 * @file main.ts
 * @module app
 *
 * Process entry point of the API (`npm run dev -w @entrygate/api`, PM2 in production).
 * Validates the environment before Nest boots, so a bad `.env` stops the process with a clear
 * list of problems (names only, never values) instead of a stack trace from deep inside a module.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { API_PREFIX, applyServerTimeouts, configureApp } from './app.setup.js';
import { EnvValidationError, loadEnv } from './common/config/env.js';
import { AuditService } from './modules/audit/audit.service.js';
import { SchedulerService } from './modules/scheduler/scheduler.service.js';

/** API version from apps/api/package.json (dist/ and src/ are both one level below it). */
function apiVersion(): string {
  const file = path.resolve(import.meta.dirname, '../package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
  return typeof pkg.version === 'string' ? pkg.version : 'unknown';
}

async function bootstrap(): Promise<void> {
  const env = loadEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app, env);
  // Loopback by default (API_HOST, review n7): only the reverse proxy should reach the API.
  await app.listen(env.API_PORT, env.API_HOST);
  // A14: slowloris protection if nginx is ever bypassed.
  applyServerTimeouts(app.getHttpServer());
  Logger.log(
    `Entry Gate API listening on ${env.API_HOST}:${env.API_PORT}/${API_PREFIX} (${env.NODE_ENV})`,
    'Bootstrap',
  );
  // SYSTEM.APP_STARTED, once per active tenant (ADR-016). Not in a lifecycle hook, so
  // integration tests (which build the app themselves) don't write it. A failure here is logged
  // but doesn't stop the API: /health reports the database state.
  try {
    const tenants = await app
      .get(AuditService)
      .recordAppStarted({ version: apiVersion(), nodeEnv: env.NODE_ENV });
    Logger.log(`SYSTEM.APP_STARTED recorded for ${tenants} tenant(s)`, 'Bootstrap');
  } catch (err) {
    Logger.error(`Could not record SYSTEM.APP_STARTED: ${(err as Error).message}`, 'Bootstrap');
  }
  // The job poller starts here, not in a lifecycle hook, for the same reason: integration tests
  // drive the scheduler by calling tick() themselves (ADR-034). SCHEDULER_ENABLED=false disables it.
  const scheduler = app.get(SchedulerService);
  scheduler.start();
  Logger.log(
    scheduler.isRunning
      ? `Scheduler polling every ${scheduler.pollSeconds}s`
      : 'Scheduler disabled (SCHEDULER_ENABLED=false)',
    'Bootstrap',
  );
}

bootstrap().catch((err: unknown) => {
  if (err instanceof EnvValidationError) {
    console.error(err.message);
  } else {
    console.error('API failed to start:', err);
  }
  process.exit(1);
});
