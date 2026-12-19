# Vedra Visit (code name: Entry Gate): Claude working guide

**Product name: Vedra Visit** by Vedra Tech. Tagline "Smart visits. Seamless check-ins." Domain `visit.vedratech.com`. Target: corporate offices, schools, commercial buildings.
Internal code names stay `entrygate` / `@entrygate/*` / `eg_*` (packages, DB, roles, cookies); user-facing text says "Vedra Visit".

Entry Gate is a **highly configurable Visitor Management System (VMS)** built by Vedra Tech.
Security guards check visitors in and out at company gates. Hosts approve visitors from a PWA (push notifications).
Admins configure everything (forms, check-in steps, approval rules, notifications, roles, labels) without code.
Every action is recorded in a tamper-evident audit trail.

## Start of every session (mandatory)

1. Read [docs/PROGRESS.md](docs/PROGRESS.md). It shows the current step, what is done and **the next task**.
2. Read the section of [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) relevant to that task. The design is the source of truth.
3. Skim [docs/DECISIONS.md](docs/DECISIONS.md) for decisions that may affect the task.
4. Then work. **Before you stop**, update PROGRESS.md (use the `progress-update` skill). Another Claude session must be able to continue from it with no other context.

## Key documents

| File | Purpose |
|---|---|
| [PLAN.md](PLAN.md) | Business plan, full feature list (MVP / Phase 2 / Phase 3) |
| [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) | Architecture, data model, config engine, audit, API, screens, build order |
| [docs/FEATURES.md](docs/FEATURES.md) | Feature catalogue: what exists, where it lives, config keys, permissions, status |
| [docs/DEMO_PLAN.md](docs/DEMO_PLAN.md) | **Client demo 2026-12-18 13:00**: demo story, waves, contract (priority until the demo) |
| [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) | Click-by-click presenter script, accounts, reset steps, fallbacks |
| [docs/ROADMAP.md](docs/ROADMAP.md) | All phases → steps → agent waves, contracts, acceptance criteria |
| [docs/PROGRESS.md](docs/PROGRESS.md) | Live status + task checklist + session log + next steps |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture decision log (append-only) |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Coding, commenting, naming, API, DB, audit and config rules |
| [docs/SETUP.md](docs/SETUP.md) | Local environment setup, commands, troubleshooting |
| [docs/SERVER_SECURITY.md](docs/SERVER_SECURITY.md) | Server software, security, provisioning (`deploy/vps/provision.sh`), backups (R2), moving to a new server, checklists |

Other AI tools (Codex, Cursor, Copilot, Gemini…) start from [AGENTS.md](AGENTS.md), which points back here.

## Stack (summary)

npm-workspaces monorepo · TypeScript 6.0 (TS 7 blocked by typescript-eslint, ADR-011) · ESM everywhere · exact version pins
- `apps/api`: NestJS 12 + Prisma 7 (adapter-pg) + PostgreSQL 18 (local), Zod 4, json-logic rules, Web Push
- `apps/web`: React 19.3 + Vite 8 + Ant Design 6 + React Router 8 + TanStack Query 5, PWA (vite-plugin-pwa 2)
- `packages/shared`: built to `dist/` for Node; Vite/Vitest/typecheck read its source via the `@entrygate/source` export condition (ADR-012)
- npm install scripts are allow-listed in the root `allowScripts` (ADR-013): update it when upgrading argon2, prisma or esbuild
- `packages/shared`: Zod schemas, config registry, rules, enums shared by API and web

## Environment facts

- OS: Windows 11. Shells: PowerShell and Git Bash. Node 26, npm 11, Docker available.
- PostgreSQL 18 runs **locally as a Windows service** (`postgresql-x64-18`) on `localhost:5432`.
  Superuser `postgres`. The password is in the **gitignored** `.env` (`PG_SUPERUSER_PASSWORD`). Never copy it into committed files.
  psql: `"C:\Program Files\PostgreSQL\18\bin\psql.exe"` (not on PATH).
- The same Postgres hosts the user's other projects' databases. **Only touch the `entrygate` database and the `entrygate_*` roles.**
- Production target (later): a shared Linux server with 2 vCPU and 2 GB RAM. Keep memory use low; no Redis or MinIO in the MVP.

## Commands

(Kept current in [docs/SETUP.md](docs/SETUP.md). Fill these in as the scripts are created.)

```
npm install                 # install all workspaces
npm run db:setup            # create entrygate DB + roles (idempotent)
npm run db:migrate          # prisma migrate dev
npm run db:seed             # demo tenant/users/config
npm run dev                 # api :4100 + web :5173
npm run test                # all tests
npm run lint && npm run typecheck
```

## Non-negotiable rules

1. **Comments:** every file starts with a header comment (purpose and how it fits the system). Every exported class, function and type gets a JSDoc comment. Non-obvious logic gets a *why* comment. See [docs/CONVENTIONS.md](docs/CONVENTIONS.md#comments).
2. **Config, not code:** never hard-code behaviour that the design lists as configurable (section 5). Read it via the Config Core resolver. To add a setting, use the `add-config-key` skill.
3. **Audit everything:** every state-changing endpoint writes an audit record **in the same transaction**. Sensitive reads are audited too. Use the `add-audit-event` skill. A write without an audit record is a bug.
4. **Tenant + site scoping:** every DB query is tenant-scoped through the scoped Prisma helper. Never query raw tables without `tenant_id`.
5. **No personal data in audit `changes`, logs or push payloads.** ID numbers are never stored in full (masked + HMAC).
6. **Validate on the server** with Zod, even when the client also validates.
7. **Secrets** live only in `.env` (gitignored). Update `.env.example` when you add a variable.
8. **Record decisions:** when you choose between alternatives, append an ADR entry to [docs/DECISIONS.md](docs/DECISIONS.md).
9. **Keep docs current:** if you change behaviour, the API, the schema or the commands, update SYSTEM_DESIGN / SETUP in the same task.
10. Don't commit or push unless the user asks. Git is initialised on branch `main`.

## Agents and skills for this project

Agents (`.claude/agents/`): use them when the user asks for delegation, or for large parallel pieces of work.

| Agent | Model / effort | Use for |
|---|---|---|
| `backend-dev` | Opus / high | NestJS modules, services, controllers, config core, audit, jobs |
| `frontend-dev` | Sonnet / high | React pages and components, PWA, service worker, Config Studio UI |
| `db-engineer` | Opus / medium | Prisma schema, migrations, raw SQL (triggers, grants, indexes), seed data |
| `test-engineer` | Sonnet / medium | Unit, integration and Playwright tests; running and fixing tests |
| `code-reviewer` | Opus / high | Read-only review against the conventions: comments, audit, tenancy, security, config usage |
| `docs-keeper` | Haiku / low | Updates PROGRESS, DECISIONS, SETUP and SYSTEM_DESIGN after work is done |

Wave rules (who runs in parallel, one installer at a time, contracts first): [docs/ROADMAP.md §1](docs/ROADMAP.md).

Skills (`.claude/skills/`):

| Skill | Use for |
|---|---|
| `progress-update` | Saving progress / handoff at the end of every task or session |
| `new-api-module` | Scaffolding a NestJS feature module the standard way |
| `add-config-key` | Adding a typed, scoped configuration key to the registry |
| `add-audit-event` | Making an action auditable correctly |
| `db-change` | Changing the schema: migration, grants, seed, docs |
| `new-web-page` | Adding a React page with routing, permissions, labels and API hooks |
| `dev-env` | Starting, resetting and troubleshooting the local environment |
