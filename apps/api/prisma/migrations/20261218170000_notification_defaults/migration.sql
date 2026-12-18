-- Default notification rules and templates for tenants that have none (ADR-034).
-- Why: a live tenant deployed WITHOUT the demo seed (SEED=1 resets Config Studio overrides, so it
-- is never used on live) had no rules, so no push / in-app alert was ever sent. Data only, no
-- schema change. Never overwrites: a tenant with any rule (resp. template) of its own is skipped,
-- and ON CONFLICT DO NOTHING guards the natural keys. Not audited, like the seed: these are the
-- product defaults, and every later change goes through Config Studio (audited + history).
-- GENERATED from apps/api/src/modules/notifications/notification-defaults.ts
-- (notificationDefaultsSql); notification-defaults.spec.ts fails if this file and the module drift.
-- Do not edit by hand. gen_random_uuid() is used because the server runs PostgreSQL 16 (no uuidv7()).

INSERT INTO "notification_rules" ("id", "tenant_id", "name", "event", "recipient", "definition", "updated_at")
SELECT gen_random_uuid(), t."id", r.name, r.event, r.recipient, r.definition::jsonb, CURRENT_TIMESTAMP
  FROM "tenants" t
 CROSS JOIN (VALUES
  ('Ask the approver', 'APPROVAL_REQUESTED', 'CURRENT_APPROVER', '{"ladder":[{"afterMinutes":0,"channels":["PUSH","IN_APP_RING","IN_APP"]},{"afterMinutes":2,"channels":["PUSH"]},{"afterMinutes":4,"action":"SHOW_CALL_HOST_TO_GUARD"}],"stopWhen":"APPROVAL_DECIDED","quietHours":null}'),
  ('Tell the gate the decision', 'APPROVAL_DECIDED', 'GATE_GUARDS', '{"ladder":[{"afterMinutes":0,"channels":["IN_APP"]}],"quietHours":null}'),
  ('Visitor arrived', 'VISITOR_ARRIVED', 'HOST', '{"ladder":[{"afterMinutes":0,"channels":["PUSH","IN_APP"]}],"quietHours":null}'),
  ('Approval timed out', 'APPROVAL_TIMEOUT', 'GATE_GUARDS', '{"ladder":[{"afterMinutes":0,"channels":["IN_APP"]}],"quietHours":null}'),
  ('Overstay alert', 'OVERSTAY', 'ROLE:SECURITY_ADMIN', '{"ladder":[{"afterMinutes":0,"channels":["IN_APP"]}],"quietHours":null}'),
  ('Watchlist hit', 'WATCHLIST_HIT', 'ROLE:SECURITY_ADMIN', '{"ladder":[{"afterMinutes":0,"channels":["PUSH","IN_APP"]}],"quietHours":null}')
) AS r(name, event, recipient, definition)
 WHERE NOT EXISTS (SELECT 1 FROM "notification_rules" x WHERE x."tenant_id" = t."id")
ON CONFLICT ("tenant_id", "name") DO NOTHING;

INSERT INTO "notification_templates" ("id", "tenant_id", "event", "channel", "locale", "title", "body", "updated_at")
SELECT gen_random_uuid(), t."id", v.event, c.channel, v.locale, v.title, v.body, CURRENT_TIMESTAMP
  FROM "tenants" t
 CROSS JOIN (VALUES
  ('APPROVAL_REQUESTED', 'en', 'Visitor waiting for your approval', 'A {{visitorType}} visitor is waiting at {{gate}}. Tap to approve or reject.'),
  ('APPROVAL_REQUESTED', 'hi', 'आगंतुक आपकी स्वीकृति की प्रतीक्षा में', '{{gate}} पर एक {{visitorType}} आगंतुक प्रतीक्षा कर रहा है। स्वीकृत या अस्वीकार करने के लिए टैप करें।'),
  ('APPROVAL_DECIDED', 'en', 'Approval {{decision}}', 'Visit {{badgeNo}}: the host has {{decision}} the visit.'),
  ('APPROVAL_DECIDED', 'hi', 'स्वीकृति: {{decision}}', 'विज़िट {{badgeNo}}: मेज़बान ने निर्णय {{decision}} दिया।'),
  ('VISITOR_ARRIVED', 'en', 'Your visitor has arrived', 'A {{visitorType}} visitor checked in at {{gate}}.'),
  ('VISITOR_ARRIVED', 'hi', 'आपका आगंतुक आ गया है', '{{gate}} पर एक {{visitorType}} आगंतुक ने चेक-इन किया।'),
  ('APPROVAL_TIMEOUT', 'en', 'No answer from the host', 'A {{visitorType}} visitor at {{gate}} has waited {{minutes}} minutes. Call the host.'),
  ('APPROVAL_TIMEOUT', 'hi', 'मेज़बान से कोई उत्तर नहीं', '{{gate}} पर {{visitorType}} आगंतुक {{minutes}} मिनट से प्रतीक्षा में है। मेज़बान को कॉल करें।'),
  ('OVERSTAY', 'en', 'Visitor overstaying', 'Visit {{badgeNo}} at {{site}} is past its expected time.'),
  ('OVERSTAY', 'hi', 'आगंतुक समय से अधिक रुका', '{{site}} पर विज़िट {{badgeNo}} अपेक्षित समय से अधिक हो गई है।'),
  ('WATCHLIST_HIT', 'en', 'Watchlist match', 'A watchlist match was flagged at {{gate}}. Open the app for details.'),
  ('WATCHLIST_HIT', 'hi', 'वॉचलिस्ट मिलान', '{{gate}} पर वॉचलिस्ट मिलान हुआ। विवरण के लिए ऐप खोलें।')
) AS v(event, locale, title, body)
 CROSS JOIN (VALUES ('PUSH'), ('IN_APP')) AS c(channel)
 WHERE NOT EXISTS (SELECT 1 FROM "notification_templates" x WHERE x."tenant_id" = t."id")
ON CONFLICT ("tenant_id", "event", "channel", "locale") DO NOTHING;
