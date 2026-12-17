---
name: dev-env
description: Start, stop, reset and troubleshoot the Entry Gate local development environment on Windows (local PostgreSQL 18 service, API, web, env file, ports, HTTPS tunnel for phone/push testing). Use when running the app, when setup fails, or when onboarding a new machine.
---

# Local development environment

Full details: `docs/SETUP.md`. This skill is the quick operational guide.

## Facts
- PostgreSQL 18 Windows service `postgresql-x64-18` on `localhost:5432`. psql: `"C:\Program Files\PostgreSQL\18\bin\psql.exe"`.
- Superuser credentials and app DB URLs are in `.env` (gitignored). Template: `.env.example`.
- Ports: API `4100`, web `5173`.

## Common tasks
| Task | Command |
|---|---|
| First-time setup | `npm install` → `npm run db:setup` → `npm run db:migrate` → `npm run db:seed` |
| Run everything | `npm run dev` |
| Reset the dev DB (destroys entrygate data only) | `npm run db:reset` |
| Is Postgres running? | PowerShell: `Get-Service postgresql-x64-18` |
| Start Postgres | `Start-Service postgresql-x64-18` (may need an admin shell; ask the user) |
| Who is using a port? | `Get-NetTCPConnection -LocalPort 4100 -State Listen` |
| Phone testing (camera/push need HTTPS) | `cloudflared tunnel --url http://localhost:5173`, then set `PUBLIC_WEB_URL` in `.env` |

## Troubleshooting
- `password authentication failed`: check `.env` against SETUP.md; re-run `npm run db:setup` (it re-sets the role passwords).
- `permission denied for table`: a migration forgot the grants for `entrygate_app` (see the `db-change` skill).
- `UPDATE on audit_logs not allowed`: working as intended. The audit log is append-only.
- Camera or push not working on a phone: the page must be served over HTTPS (tunnel), not `http://<ip>`.

When you stop processes you started, stop only those (by PID), not other node processes on the machine.
