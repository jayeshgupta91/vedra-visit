# Vedra Visit

*Smart visits. Seamless check-ins.* · https://visit.vedratech.com · by **Vedra Tech**

(Code name: **Entry Gate**. Packages, database, roles and cookies keep the `entrygate` / `eg_*` names; everything a user reads says "Vedra Visit".)

A **highly configurable Visitor Management System** for corporate offices, schools and commercial buildings.

- **Guards** check visitors in and out at the gate on a tablet: a guided check-in, photo, badge with QR code, offline check-out queue and an evacuation ("who is inside") list.
- **Hosts** approve visitors from a phone (installable PWA, push notification and a ringing approval screen).
- **Admins** configure everything without code: visitor types and their forms, users and hosts, roles and permissions, sites and gates, a watchlist, reports.
- **Auditors and security supervisors** see every action in a tamper-evident audit trail (hash-chained, verifiable on screen and exportable).

## Highlights

- **Config, not code.** Forms, labels and behaviour come from versioned configuration; screens render from it (`DynamicForm`, labels via `useLabel`).
- **Everything is audited.** Each state-changing action writes an audit record in the same database transaction; sensitive reads are recorded too. No personal data goes into audit changes, logs or push payloads.
- **Multi-tenant and multi-site.** Every query is tenant-scoped; users are limited to their sites and gates.
- **A real app.** Installable PWA, offline shell and banner, update prompt, Wake Lock on guard screens, English and Hindi, dark and high-contrast themes.
- **Easy by design.** Large touch targets, few taps, plain-language errors, skeleton loading, undo, a Ctrl+K quick search for admins and a short first-run tour for each role.

## Tech stack

npm-workspaces monorepo, TypeScript (strict), ESM, exact version pins.

| Area | Stack |
|---|---|
| `apps/api` | NestJS 12, Prisma 7 (adapter-pg), PostgreSQL 18, Zod 4, json-logic rules, Web Push |
| `apps/web` | React 19, Vite 8, Ant Design 6, React Router 8, TanStack Query 5, PWA (vite-plugin-pwa 2, Workbox `injectManifest`) |
| `packages/shared` | Zod contracts, config registry, rules and enums shared by API and web |

## Quick start (local)

Prerequisites (Node, npm, PostgreSQL 18, a `.env` file) and troubleshooting are in **[docs/SETUP.md](docs/SETUP.md)**. In short, from the repository root:

```
npm install                 # install all workspaces
npm run db:setup            # create the entrygate database and roles (idempotent)
npm run db:migrate          # apply migrations
npm run db:seed             # demo tenant, users and configuration
npm run dev                 # API on :4100 and web on :5173
```

Open http://localhost:5173 and log in with one of the demo accounts below.

No database at hand? The web app has an in-app mock API for UI work: `npm run dev:mock -w @entrygate/web` (same demo accounts, no server).

Other useful commands: `npm run test` (all tests), `npm run lint && npm run typecheck`, `npm run build`. The full list is in [docs/SETUP.md](docs/SETUP.md#4-scripts).

### Demo accounts (local only)

Created by `npm run db:seed` for the organisation **`demo`** ("Demo Corp"). These credentials are public and exist **only in local development and demo databases**: never seed a production database (the seed refuses `NODE_ENV=production`).

Everybody signs in the same way: **email or mobile number + password** (ADR-041). No organisation field is needed; it is asked only when the same email or mobile exists in two organisations.

| Email | or mobile | Password | Role | Lands on |
|---|---|---|---|---|
| `admin@demo.local` | | `Demo@1234` | Admin | admin |
| `security@demo.local` | | `Demo@1234` | Security supervisor | admin |
| `guard@demo.local` | `9820011010` | `Demo@1234` | Guard | gate |
| `auditor@demo.local` | | `Demo@1234` | Auditor | audit |
| `asha@demo.local` (E001 Asha Rao) | `9820011001` | `Demo@1234` | Host | host |
| `vikram@demo.local` (E002 Vikram Singh) | `9820011002` | `Demo@1234` | Host | host |
| `priya@demo.local` (E003 Priya Nair) | `9820011003` | `Demo@1234` | Host | host |
| `rahul@demo.local` (E004 Rahul Mehta) | `9820011004` | `Demo@1234` | Host | host |
| `neha@demo.local` (E005 Neha Kapoor) | `9820011005` | `Demo@1234` | Host | host |
| `director@demo.local` (D001 Demo Director) | `9820011006` | `Demo@1234` | Admin + receives visitors | admin, "Switch screen" → host |

Mobiles can also be typed as `+91 98200 11001`.

## Demo walkthrough

A fifteen-minute story that shows the whole product: make it yours in Config Studio, a first-time visitor at the gate with a photo, the host's approval on a phone, the badge, a repeat visitor, who is inside, check-out, people, reports and the audit trail with its integrity check.

The click-by-click presenter script (accounts, screen set-up, reset steps and fallbacks) is **[docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)**. The reasons behind the story are in [docs/DEMO_PLAN.md](docs/DEMO_PLAN.md).

## Repository layout

```
apps/api         NestJS API (modules per feature, Prisma schema and migrations, seed)
apps/web         React PWA (pages per role under src/pages, shared UI in src/components)
packages/shared  Contracts, config registry, rules and enums used by both
docs/            Design, roadmap, progress, decisions, conventions, setup
deploy/vps       Deployment scripts for the shared Linux server (see its README)
scripts/         Database setup and reset helpers
```

## Documentation

| Document | What it covers |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Local environment, scripts, demo accounts, testing on a phone, troubleshooting |
| [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) | Architecture, data model, config engine, audit, API, screens (source of truth) |
| [PLAN.md](PLAN.md) | Business plan and the full feature list (MVP, phase 2, phase 3) |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases, steps, agent waves and acceptance criteria |
| [docs/PROGRESS.md](docs/PROGRESS.md) | Live status, task checklist and the next task |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture decision log (append-only) |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Coding, commenting, naming, API, database, audit and config rules |
| [docs/DEMO_PLAN.md](docs/DEMO_PLAN.md) · [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) | The client demo: story and presenter script |
| [deploy/vps/README.md](deploy/vps/README.md) | Deploying to the shared server |
| [CLAUDE.md](CLAUDE.md) | Working guide for Claude and contributors |

## Contributing

Read [docs/CONVENTIONS.md](docs/CONVENTIONS.md) first. The short version: a header comment on every file and JSDoc on every export, behaviour comes from configuration, every write is audited in the same transaction, every query is tenant-scoped, the server validates with Zod even when the client does too, and secrets live only in the gitignored `.env`.
