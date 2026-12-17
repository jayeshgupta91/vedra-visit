---
name: add-config-key
description: Add a typed, scoped configuration setting to the Entry Gate config registry and use it in API/web code. Use whenever behaviour should be configurable (feature switch, limit, timeout, toggle, text), instead of hard-coding a value.
---

# Adding a configuration key

Background: SYSTEM_DESIGN §5 (registry, scopes, resolution, snapshot). Config is the product's core value, so every key must be well described.

## Steps

1. **Declare it** in `packages/shared/src/config/registry.ts`:
   ```ts
   defineConfig({
     key: 'visit.maxDurationMinutes',        // dotted: <area>.<camelName>
     group: 'Visit rules',                   // Config Studio section
     label: 'Maximum visit duration (minutes)',
     schema: z.number().int().min(15).max(1440),
     default: 480,                           // a safe default: the app must work untouched
     scopes: ['TENANT', 'SITE', 'VISITOR_TYPE'], // only the levels where overriding makes sense
     ui: { widget: 'number', help: 'After this time the visit is flagged as overstay.' },
     sensitive: false,                       // true → value encrypted, never sent to the browser
     clientVisible: true,                    // included in /config/snapshot for the web app
   });
   ```
2. **Read it** in the API with `await this.config.resolve('visit.maxDurationMinutes', scope)`. `scope` comes from the request context and the entity (site/gate/visitor type). In the web app, use `useConfig('visit.maxDurationMinutes')`.
3. **Test it:** add a case to the resolver tests if the scope behaviour is new, and a test for the feature that depends on the value.
4. **Document it:** add a row to SYSTEM_DESIGN §5.4 if it introduces a new area. Registry `label`/`help` are the user documentation.
5. **Presets:** if a preset in `presets/*.json` should use a non-default value, set it there.

## Rules
- Never read `process.env` for business behaviour; env vars are for infrastructure and secrets only.
- Removing or renaming a key needs a data migration for `config_entries`; record an ADR.
- Config changes are audited automatically by the config service (`CONFIG.UPDATED` with before/after).
