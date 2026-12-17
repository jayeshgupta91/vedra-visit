---
name: new-api-module
description: Scaffold a new NestJS feature module in apps/api following Entry Gate conventions (thin controller, Zod schemas, permission guard, tenant-scoped service, audit in the same transaction, tests, comments). Use when adding a new backend feature area or resource.
---

# New API module

Look at an existing module (e.g. `apps/api/src/modules/users/`) first and copy its structure exactly.

## Files: `apps/api/src/modules/<name>/`

| File | Contents |
|---|---|
| `<name>.module.ts` | Nest module; imports `PrismaModule`, `AuditModule`, `ConfigCoreModule` as needed |
| `<name>.schemas.ts` | Zod schemas for request bodies and queries (import shared ones from `@entrygate/shared` if the web app uses them too) |
| `<name>.controller.ts` | Routes under `/api/v1/...`; `@RequirePermission('x.y')` on every route; `ZodValidationPipe`; no business logic |
| `<name>.service.ts` | Business logic; inject `TenantPrismaService` (tenant forced from `RequestContext`); writes inside `this.db.client.$transaction(tx => …)` together with `audit.record(tx, …)` |
| `<name>.service.spec.ts` | Unit tests for the service logic |

Then register the module in `app.module.ts`.

## Checklist
- [ ] File header comment and JSDoc on every export (CONVENTIONS §1)
- [ ] Permission names exist in `packages/shared/src/config/permissions.ts` (add them there and to the seed's role mapping)
- [ ] Every query filters by `tenantId` (and `siteId` where guards/hosts can reach it)
- [ ] Every write records an audit event in the same transaction (`add-audit-event` skill)
- [ ] Sensitive reads call `audit.recordAccess()`
- [ ] Configurable behaviour comes from `ConfigService.resolve()`, not constants
- [ ] Errors use stable codes `{ code, message }`
- [ ] Lists use cursor pagination
- [ ] Endpoints added to SYSTEM_DESIGN §8
- [ ] Tests written and run; typecheck + lint pass
- [ ] `progress-update` skill run
