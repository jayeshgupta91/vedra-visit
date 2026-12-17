/**
 * @file uuid-param.ts
 * @module common/validation
 *
 * `@Param('id', UuidParam)`: validates a path id as a UUID (any version: runtime ids are v7,
 * seeded demo ids are v5) and answers 400 VALIDATION_FAILED otherwise, before a query runs.
 */
import { z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe.js';

/** Pipe instance for UUID path parameters. */
export const UuidParam = new ZodValidationPipe(z.uuid());
