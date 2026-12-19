# AGENTS.md: entry point for AI coding tools (Codex, Cursor, Copilot, Gemini, Claude…)

**Vedra Visit** (code name **Entry Gate**) by Vedra Tech: a highly configurable Visitor Management System. Guards check visitors in/out at gates, hosts approve from a PWA (push), admins configure everything without code, every action is in a tamper-evident audit trail. Internal names stay `entrygate` / `@entrygate/*` / `eg_*`; user-facing text says "Vedra Visit".

## Read these first (in order)

1. [CLAUDE.md](CLAUDE.md): the full project rules. **They apply to every AI tool, not only Claude.**
2. [docs/PROGRESS.md](docs/PROGRESS.md): current status and **the next task**. Update it before you stop.
3. [docs/FEATURES.md](docs/FEATURES.md): what exists, where it lives, config keys, permissions, status.
4. [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md): the design (source of truth); read the section for your task.
5. [docs/CONVENTIONS.md](docs/CONVENTIONS.md): coding, comments, naming, API, DB, audit rules. Also: [docs/DECISIONS.md](docs/DECISIONS.md) (why), [docs/SECURITY_PLAN.md](docs/SECURITY_PLAN.md), [docs/SETUP.md](docs/SETUP.md).
6. Servers (setup, hardening, backups, moving to a new server): [docs/SERVER_SECURITY.md](docs/SERVER_SECURITY.md) and [deploy/vps/README.md](deploy/vps/README.md). Never apply or deploy to a server without the owner's go.

## Non-negotiable rules (summary; CLAUDE.md is authoritative)

1. **Comments:** every file starts with a header comment; every exported class/function/type has JSDoc; non-obvious logic gets a *why* comment.
2. **Config, not code:** behaviour an admin may want to change is a key in the config registry (`packages/shared/src/config/registry.ts`), read via the Config Core resolver.
3. **Audit everything:** every state-changing endpoint writes an audit record **in the same DB transaction**; sensitive reads too. A write without an audit record is a bug.
4. **Tenant + site scoping:** every query goes through the scoped Prisma helper; never query tables without `tenant_id`.
5. **No personal data** in audit `changes`, logs or push payloads. ID numbers are never stored in full (masked + HMAC).
6. **Validate on the server** with Zod, even when the client validates.
7. **Secrets only in `.env`** (gitignored). Update `.env.example` when you add a variable.
8. **Record decisions:** append an ADR to `docs/DECISIONS.md` when you choose between alternatives.
9. **Keep docs current:** update FEATURES.md, SYSTEM_DESIGN, SETUP (and PROGRESS) in the same task as the change.
10. **Do not commit or push unless the owner asks.** **Never push or deploy without the owner's explicit go.**

## Stack

npm-workspaces monorepo, TypeScript 6.0, ESM, exact version pins.
`apps/api` NestJS 12 + Prisma 7 (adapter-pg) + PostgreSQL, Zod 4 · `apps/web` React 19 + Vite 8 + Ant Design 6 PWA + TanStack Query · `packages/shared` Zod contracts, config registry, permissions, enums.

## Commands (details: docs/SETUP.md)

```
npm install            npm run db:setup      # create entrygate DB + roles (idempotent)
npm run db:migrate     npm run db:seed       # migrate / demo data
npm run dev            # api :4100 + web :5173      npm run dev:mock -w @entrygate/web  # web with mock API
npm run typecheck && npm run lint
npm run test:unit      npm run test:int      npm run test:e2e      npm run build
```

## Environment facts

- Windows 11 (PowerShell, Git Bash), Node 26, npm 11. PostgreSQL 18 runs **locally as a Windows service** on `localhost:5432`.
- That Postgres also hosts the owner's other projects. **Only touch the `entrygate` / `entrygate_test` databases and the `entrygate_*` roles.**
- Secrets (including the Postgres superuser password) live only in the gitignored `.env` / `.env.deploy`. Never copy them into committed files, logs or chat.
- Production is a shared 2 GB Linux VPS: keep memory low, no Redis. Live at visit.vedratech.com; **deploys only on the owner's explicit go.**
- Other sessions may edit the working tree at the same time: stage only your own files (never `git add -A`).
