# @entrygate/web

React 19 + Vite 8 + Ant Design 6 PWA for guards, hosts, admins and auditors (SYSTEM_DESIGN §9).

```
npm run dev -w @entrygate/web         # :5173, /api proxied to the API on :4100
npm run dev:mock -w @entrygate/web    # no API needed: in-app mock of the auth contract (dev only)
npm run build -w @entrygate/web       # typecheck + production build + service worker
npm run test -w @entrygate/web        # Vitest + Testing Library (jsdom)
node apps/web/scripts/route-size.mjs  # gzipped JS per route; guard budget 250 KB
```

Layout of `src/`: `app/` providers + lazy routes, `auth/` session + permission gate, `api/` client and
TanStack Query hooks (`api/mock/` is dev only), `i18n/` label dictionaries (`useLabel`), `theme/` AntD
tokens + branding, `layouts/` + `pages/` per role, `components/` shared UI, `pwa/` install/update/offline,
`sw.ts` the service worker. Details and conventions: docs/CONVENTIONS.md §7, docs/SETUP.md §4.

## Demo-track screens (docs/DEMO_PLAN.md)

Brand: **Vedra Visit** by Vedra Tech (`theme/branding.ts`, manifest in `vite.config.ts`, icons by `npm run icons -w @entrygate/web`).

| Route | Screen | Code |
|---|---|---|
| `/guard/check-in` | Check-in stepper (mobile, lookup, type, photo, details, host, review + consent) | `pages/guard/CheckInPage.tsx`, `pages/guard/checkin/` (pure rules in `checkinFlow.ts`) |
| `/guard/visit/:id` | Waiting for host (countdown, Call host, Override), rejected, approved, printable badge + QR | `pages/guard/VisitStatusPage.tsx`, `features/visit/BadgeCard.tsx` |
| `/guard/inside`, `/guard/log`, `/guard/check-out` | Inside now + emergency list, today's log, QR check-out | `pages/guard/*` |
| `/host`, `/host/approvals` | Enable alerts, pending list, full-screen ring overlay (WebAudio, polling every 3 s) | `features/ring/`, `pages/host/*` |
| `/admin` , `/admin/reports` | Dashboard, reports + Excel export | `pages/admin/*`, `components/charts.tsx` |
| `/admin/config` | Visitor types, settings and the Form builder (live preview, Publish) | `features/admin/` |
| `/admin/users` | Users & hosts: staff logins (password/PIN, unlock, deactivate) and employees/hosts (PIN login, deactivate); contract `admin-users.ts`, ADR-025 | `pages/admin/UsersPage.tsx`, `features/admin/users/`, `api/adminUsers.ts` (mock: `api/mock/mockAdminUsers.ts`) |
| `/admin/watchlist` | Watchlist (security supervisor, `watchlist.manage`): ALERT / BLOCK entries, add / edit / deactivate with reason; contract `contracts/security.ts`, ADR-026 | `pages/admin/WatchlistPage.tsx`, `features/security/`, `api/security.ts` (mock: `api/mock/mockSecurity.ts` + `mockWatchlistStore.ts`, the same store the mock gate lookup uses) |
| `/admin/sites` | Sites & Gates (`org.manage`): site cards (code, name, address, timezone, Active/Inactive, employee and inside-now counts) with their gates; add/edit site and gate (codes are fixed once created: they are in badge numbers), deactivate/reactivate behind a Popconfirm with Undo; 409s mapped to plain language; refreshes the gate selector and site pickers; contract `contracts/org-admin.ts`, ADR-027 | `pages/admin/SitesPage.tsx`, `features/admin/org/` (`siteModel.ts` pure rules), `api/orgAdmin.ts` (mock: `api/mock/mockOrgAdmin.ts` + `mockOrgStore.ts`) |
| `/admin/roles` | Roles & permissions (`user.manage`): role table/cards with System/Custom/Locked chips and counts; editor drawer with a vertical permission checklist grouped by `group`; locked roles (ADMIN, SUPER_ADMIN) read-only; permissions the admin lacks are disabled ("You can't grant a permission you don't have"); delete a custom role with no users; custom roles appear in the staff role select | `pages/admin/RolesPage.tsx`, `features/admin/roles/` (`roleModel.ts` pure rules) |
| Import CSV (`org.manage`) | "Import CSV" on the Employees tab of Users & hosts: wizard (template download, mode create / upsert, shared `parseCsv`, dry-run preview with errors-only filter, Import enabled only with 0 errors, summary). The file is not uploaded or stored; only rows are sent; PINs are never shown | `features/admin/import/` (`importModel.ts`, `ImportPreview.tsx`, `EmployeeImportModal.tsx`, lazy chunk) |
| Edit visit (`visit.edit`) | "Edit visit" button in the visit detail drawer (Inside now, Today's log) for PENDING_APPROVAL / CHECKED_IN visits: purpose, custom answers, Extend stay (+30 min / +1 h / +2 h), mandatory reason; only changed fields are sent | `features/security/EditVisitDrawer.tsx`, `editVisitModel.ts` |
| `/admin/audit`, `/auditor`, `/auditor/timeline` | Audit log, record drawer, visit timeline, integrity check; **Export** (CSV / Excel, `audit.export`) | `features/audit/` (`AuditExportModal.tsx`) |

**What each role sees (nav).** Admin: Dashboard, Config Studio, Users & hosts, Roles & permissions, Sites & Gates, Watchlist, Reports, Audit, and a "Gate" group (Inside now, Today's log, Check-in). Security supervisor (`SECURITY_ADMIN`, lands on `/admin`): Dashboard, Watchlist, Reports, Audit, Gate group; the guard header shows an "Admin area" button back. Guard: the four gate tiles. Auditor (lands on `/auditor`): Audit log, Visit timeline; Integrity check and Export are buttons on the log. Host: My visitors, Approvals, Settings.

All visit endpoints are hooks in `api/visits.ts`; the selected gate (`x-gate-id`) is in `api/gate.ts`.
`DynamicForm` (`components/DynamicForm.tsx`) renders the published form of a type, validated with the shared
`buildCustomDataSchema` (`lib/customData.ts`).

`npm run dev:mock` also mocks the demo-track endpoints (`api/mock/mockVisits.ts`, demo data in localStorage so a
guard window and a host window share it; host E004 "Rahul Mehta" receives Rahul Sharma's approval). Mock-only
test numbers: `9000000001` (watchlist ALERT), `9000000002` (BLOCK), `9876543210` (repeat visitor). The real
API needs separate browser contexts per user (the refresh cookie is shared per browser profile).

### Configurable visitor identifier (ADR-024)

The guard's first screen asks for the tenant's configured identifier (`GET /settings/visitor-identifier`, hook
`useVisitorIdentifierConfig`): MOBILE keeps the number pad, EMAIL / ID_NUMBER / CUSTOM show a large text input
(`IdentifierInput` in `pages/guard/checkin/steps.tsx`, keyboard hints in `checkinFlow.ts`). Values are normalised with
the shared `normalizeVisitorIdentifier`; the lookup is `?identifier=`. For a non-mobile identifier the details step adds
a required Mobile field and `POST /visits` carries `identifier`. A returning visitor shows `RepeatVisitorCard` (stored
photo, name, identifier, visits, last host); "Same as last time" goes straight to review and the photo step offers
"Use this photo" first. The admin edits the setting in Config Studio, tab "Visitor identifier"
(`features/admin/VisitorIdentifierSettings.tsx`, with a live "Test a value" box). The host home lists
`GET /visits/mine` (falls back to this session's decisions on 404) and the guard's "Call host" uses `hostPhone`.

Bundle budget: label dictionaries for the non-guard-home screens are a separate lazy chunk (`i18n/enScreens.ts`, loaded
by `i18n/screens.ts` from `app/routes.tsx`), and the guard shell avoids antd Typography/Segmented so the guard route
stays under 250 KB gz (`node apps/web/scripts/route-size.mjs`). The preferences popover content is lazy.

## Phone layout (390 px) and the mobile check

Every screen works at 360-430 px portrait, on a tablet and on desktop. Shared pieces: `lib/useMediaQuery.ts`
(`useIsMobile` < 768 px, `useIsCompact` < 992 px, `useDrawerWidth`; plain `matchMedia`, so the guard route
does not pull antd Grid), `components/ResponsiveList.tsx` (table on desktop, tappable cards on a phone, "Show more"
paging; `features/admin/users/listParts` re-exports it), `components/ChoiceFilter.tsx` (Segmented on desktop,
Select on a phone) and the global phone rules in `styles.css` (full-width drawers, near-full-width modals with
stacked footer buttons, `eg-toolbar` / `eg-filters` / `eg-toolbar-actions` filter-bar classes). The admin sider
becomes a left Drawer behind a hamburger (name + Log out inside); guard header icons only; auditor menu on its own row;
form builder = tabs "Edit fields" / "Live preview"; Config Studio type list = Select. Unit tests that need the card
layout call `setMobileViewport(true)` from `test/viewport.ts`.

Verify: `E2E_SKIP_PREVIEW=1 npx playwright test -c apps/web/e2e/playwright.config.ts --project=mobile` (`e2e/mobile.spec.ts`,
390x844 touch, every route of every role, drawers/modals, no horizontal overflow, screenshots in
`apps/web/test-results/mobile-shots/`).
