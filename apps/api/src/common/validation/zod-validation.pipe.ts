/**
 * @file zod-validation.pipe.ts
 * @module common/validation
 *
 * Server-side validation with Zod (CLAUDE.md rule 6). Two ways to use it:
 *
 * 1. Globally (registered as APP_PIPE in CommonModule): any `@Body()`, `@Query()` or `@Param()`
 *    whose declared type is a DTO made with {@link createZodDto} is parsed with that DTO's schema:
 *
 *      class LoginDto extends createZodDto(LoginRequestSchema) {}
 *      @Post('login') login(@Body() body: LoginDto) { … }   // body is parsed + normalised
 *
 * 2. Explicitly, for a single argument: `@Query(new ZodValidationPipe(ListQuerySchema)) q`.
 *
 * Parsing replaces the raw value with Zod's output, so transforms (trim, lower-case, coerce,
 * defaults) apply and unknown keys are stripped before the controller sees the data.
 * Arguments without a schema pass through untouched.
 */
import { type ArgumentMetadata, Injectable, type PipeTransform } from '@nestjs/common';
import type { ValidationIssue } from '@entrygate/shared';
import type { z } from 'zod';
import { ValidationFailedException } from '../errors/app.exception.js';

/** A class carrying a Zod schema as a static `schema` property (see {@link createZodDto}). */
export interface ZodDtoClass<S extends z.ZodType = z.ZodType> {
  new (): z.output<S>;
  readonly schema: S;
}

/**
 * Creates a DTO base class from a Zod schema. The class only exists so Nest's reflected
 * parameter type can tell the global pipe which schema to use; instances are never created.
 *
 * @param schema - Usually a request schema from `@entrygate/shared`.
 * @returns A class to extend: `class LoginDto extends createZodDto(LoginRequestSchema) {}`.
 */
export function createZodDto<S extends z.ZodType>(schema: S): ZodDtoClass<S> {
  class ZodDto {
    static readonly schema = schema;
  }
  return ZodDto as unknown as ZodDtoClass<S>;
}

/**
 * Duck-typed check instead of `instanceof z.ZodType`: it keeps working even if two copies of
 * zod end up in node_modules (e.g. shared and api resolving different versions).
 */
function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { safeParse?: unknown }).safeParse === 'function'
  );
}

/**
 * Converts Zod issues into the API's `details` format (`[{ path, message }]`).
 *
 * @param issues - `error.issues` from a failed `safeParse`.
 * @returns One entry per issue, with a dot-joined path.
 */
export function toValidationIssues(issues: readonly z.core.$ZodIssue[]): ValidationIssue[] {
  return issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));
}

/** Validates and transforms request data with a Zod schema; throws 400 VALIDATION_FAILED. */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  /**
   * @param schema - Optional fixed schema. Without it, the schema is taken from the argument's
   *                 DTO class (global use).
   */
  constructor(private readonly schema?: z.ZodType) {}

  /**
   * @param value    - Raw body/query/param value.
   * @param metadata - Nest metadata; `metatype` is the declared parameter type.
   * @returns The parsed value, or `value` unchanged when no schema applies.
   * @throws ValidationFailedException when parsing fails.
   */
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    // Custom decorators (e.g. the future @CurrentUser) are not request input: never validate them.
    if (metadata.type === 'custom') return value;
    const schema = this.schema ?? (metadata.metatype as { schema?: unknown } | undefined)?.schema;
    if (!isZodSchema(schema)) return value;
    const result = schema.safeParse(value);
    if (!result.success)
      throw new ValidationFailedException(toValidationIssues(result.error.issues));
    return result.data;
  }
}
