# Demo track: client demo on 2026-12-18, 13:00

**Why this exists:** on 2026-12-17 evening only Step 1 (foundation) was done, and the client demo was set for the next day.
The ROADMAP steps 2–7 are compressed into a demo track that builds the **visible client journey** on the real API + DB, keeping the two selling points: **configurable** and **fully audited**.
After the demo, development continues with ROADMAP Step 2 and hardens/replaces whatever this track simplified (listed in §5).

## 1. Demo story (what the client will see, about 12 minutes)

| # | Scene | Screen / role | Shows |
|---|---|---|---|
| 1 | "Make it yours" | Admin → Visitor types → Vendor → add a field "Laptop serial no.", publish | Configurable without code; form versioning |
| 2 | First-time visitor | Guard (tablet view) → Check-in: mobile → type Vendor → **photo** → the new field appears → host → consent → submit | Guided stepper, camera, dynamic form |
| 3 | Host approval | Host (second window / phone): a **full-screen ring** with the visitor's photo → **Approve** | Approval without WhatsApp/email |
| 4 | Badge | Guard: turns green → **print badge with QR** | Visitor pass |
| 5 | Repeat visitor | Guard → Check-in with a seeded mobile → details auto-filled → 3 taps | Speed at the gate |
| 6 | Live view | Guard → **Inside now** (overstay highlighted) → emergency list | Safety / evacuation |
| 7 | Check-out | Guard → Check-out → **scan the QR** (or search) | Fast exit |
| 8 | Management | Admin → **Dashboard** + **Reports** (charts, Excel export) | Insight |
| 9 | Trust | Admin/Auditor → **Audit log** + **visit timeline** + integrity check "OK" | Tamper-evident audit trail |
| 10 | PWA | Install the app; offline banner; dark/high-contrast themes | Modern app |

Demo data is seeded: 4 visitor types (Guest, Vendor, Contractor, Interview candidate), 5 hosts, ~60 past visits over 14 days (charts), 3 people currently inside (1 overstaying), 1 repeat visitor (mobile `9876543210`).

## 2. Waves (agents)

| Wave | Agent(s) | Work | Status |
|---|---|---|---|
| D0 | orchestrator | Shared contracts `packages/shared/src/contracts/forms.ts` + `visits.ts` (the API contract below), this plan | done |
| D0 | backend-dev | Step-1 review fixes, narrowed: #1 blocker, #3, #4/#9 grace window, #7b. Rest deferred | running |
| D0 | frontend-dev | Finish the cross-tab refresh (#9) + tests | running |
| D1 | db-engineer | Schema: visitor_types, forms, form_versions, visitors, visits, approvals, files, watchlist (minimal), counters; seed demo data | next |
| D2 | backend-dev ‖ frontend-dev | **be:** modules visitor-types (+ form publish), employees, visitors (lookup), files (sharp), visits (check-in/out, state machine, badge no, QR token, inside, list, pending, override), approvals, dashboard, reports (+ xlsx), audit log viewer; every write audited. **fe:** Check-in stepper (camera, DynamicForm, host typeahead, consent), badge print + QR, Check-out (QR scan + search), Inside now, Today's log, host approvals + **ring screen** (polling), admin Visitor types + **Form builder**, Dashboard, Reports, Audit log + visit timeline | after D0/D1 |
| D3 | test-engineer | Playwright E2E of the demo story (§1) end-to-end on the real stack; fix blockers | after D2 |
| D4 | docs-keeper + orchestrator | `docs/DEMO_SCRIPT.md` (click-by-click script + accounts + reset steps), PROGRESS, final check, git commit if the user agrees | last |

**Cut-off:** the app must be demo-ready, with a written script, by **10:00 on 2026-12-18**, leaving 3 hours for the user to rehearse. If time runs short, cut from the bottom of §1 (keep scenes 1–7).

## 3. API contract (implemented by backend, consumed by frontend)

Source of truth: `packages/shared/src/contracts/visits.ts` and `forms.ts` (Zod + JSDoc on each route). Summary:

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | /visitor-types | visit.checkin or visit.view | Active types + published form |
| GET | /admin/visitor-types | config.manage | All types |
| POST/PUT | /admin/visitor-types(/:id) | config.manage | `VisitorTypeUpsertSchema`; audited CONFIG |
| PUT | /admin/visitor-types/:id/form | config.manage | Publish a new form version; audited `CONFIG.FORM_PUBLISHED` |
| GET | /employees?search=&limit= | visit.checkin | Host picker |
| GET | /visitors/lookup?mobile= | visit.checkin | Auto-fill + watchlist status |
| POST | /files?kind=VISITOR_PHOTO | visit.checkin | multipart `file` → `{id}`; sharp 640 px JPEG |
| GET | /files/:id | visit.view or approval.decide | Auth'd image stream; access audited |
| POST | /visits | visit.checkin | Check-in; `x-gate-id`; → `VisitSummary` (CHECKED_IN or PENDING_APPROVAL) |
| POST | /visits/checkout | visit.checkout | `{qrToken}` or `{visitId}` |
| POST | /visits/:id/override | visit.override | Reason required |
| GET | /visits/inside · /visits/pending · /visits?… · /visits/:id | visit.view | Lists + detail |
| GET | /approvals/mine | approval.decide | Host's pending visits (web polls ~3 s) |
| POST | /approvals/:visitId/decision | approval.decide | APPROVE / REJECT |
| GET | /dashboard/today | visit.view | Counters + 7 days |
| GET | /reports/summary · /reports/export | report.view / report.export | Excel export audited |
| GET | /audit/logs · /audit/entity/:entity/:id | audit.view | Viewer + timeline |

Live updates use **polling** (TanStack Query `refetchInterval` 3–5 s) in the demo track instead of SSE (simpler; SSE comes in Step 2).

## 4. Rules for the demo track
- Real API + real DB. No mock in the demo.
- Every write is audited in the same transaction (unchanged rule). Tenant/site scoping unchanged.
- Comments per CONVENTIONS (file headers, JSDoc).
- Keep the guard route lazy: the camera and QR libraries load only on their pages (route budget).
- Visual quality matters: AntD 6, large touch targets, clear status colours, Indian date format.

## 5. Simplifications to revisit after the demo (→ ROADMAP Step 2+)
- Config core (registry, scopes, rules, snapshot) not built yet: visitor-type flags (approval, photo, max duration) live as columns; form `showIf` rules not yet supported.
- Approvals: single step (host only); no escalation ladder, no Web Push yet (in-app ring via polling). A guard override covers a non-responding host.
- Live updates by polling, not SSE.
- Check-in steps fixed in code (no flow editor yet).
- Review items deferred from Step 1: #2, #6, #7a, n1–n7, n11 (see `docs/reviews/step-1-review.md`).
