/**
 * @file test/setup-env.ts
 * @module api/test
 *
 * Runs in every integration test worker before the test file is imported: points the API's
 * DATABASE_URL at the test database. Must run before `loadEnv()` (common/config/env.ts) caches
 * the environment; `process.loadEnvFile` never overwrites a variable that is already set.
 */
import { testDbUrls } from './test-db.js';

const { app } = testDbUrls();
process.env.DATABASE_URL = app;
process.env.NODE_ENV = 'test';
// Small pool: tests run one file at a time.
process.env.DB_POOL_MAX = '5';
