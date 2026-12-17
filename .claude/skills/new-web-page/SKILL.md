---
name: new-web-page
description: Add a page to the Entry Gate React PWA (apps/web) with routing, role/permission gating, configurable labels, config-driven behaviour, TanStack Query hooks and comments. Use when building any new screen for guard, host, admin or auditor.
---

# New web page

Background: SYSTEM_DESIGN §9 (screens), CONVENTIONS §7.

## Steps

1. Create `apps/web/src/pages/<role>/<PageName>.tsx`, with a file header and a component JSDoc saying what it shows, who uses it, and which permission and config keys govern it.
2. API access: add or extend a hook in `apps/web/src/api/<area>.ts` (TanStack Query, typed with `@entrygate/shared` types). No `fetch` inside components.
3. Register the route in `apps/web/src/app/routes.tsx` inside the right role layout, wrapped in `<RequirePermission permission="...">`.
4. Add a menu entry, if it needs one, in the role layout's menu config (also permission-gated).
5. Text goes through `useLabel('page.key')`. Add default English labels in `apps/web/src/i18n/en.ts` (and `hi.ts` when it exists).
6. Behaviour comes from `useConfig()`: never hard-code limits, toggles or step lists.
7. Guard pages: large touch targets (≥ 48 px), test at 800×1280 and 1280×800. Host pages: mobile-first (360 px wide).
8. Loading, empty and error states use the shared components.
9. Verify: `npm run typecheck -w apps/web`, `npm run build -w apps/web`, and open the page in the dev server. Say what you checked.
10. Run the `progress-update` skill.
