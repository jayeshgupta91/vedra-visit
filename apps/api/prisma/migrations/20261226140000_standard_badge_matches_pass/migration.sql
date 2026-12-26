-- The badge designer's templates are now what is printed and shared (ADR-066). Until now the pass
-- ignored them, and the seeded "Standard badge" did not quite describe the pass that was printed:
-- it had no logo, and the badge number stood above the date. This makes UNTOUCHED copies of it
-- match, so an organisation that never designed a badge keeps its pass.
--
-- Untouched = still version 1 with exactly the seeded blocks. A template an admin saved is never
-- changed. Data only; no schema change, no grants.

UPDATE "badge_templates"
SET "definition" = '{"blocks":[{"type":"TYPE_BAND"},{"type":"LOGO"},{"type":"PHOTO"},{"type":"NAME"},{"type":"COMPANY","field":"company"},{"type":"HOST"},{"type":"VALID_UNTIL"},{"type":"BADGE_NO"},{"type":"QR"},{"type":"ORG_NAME"}]}'::jsonb,
    "updated_at" = now()
WHERE "version" = 1
  AND "definition"::jsonb = '{"blocks":[{"type":"TYPE_BAND"},{"type":"PHOTO"},{"type":"NAME"},{"type":"COMPANY","field":"company"},{"type":"HOST"},{"type":"BADGE_NO"},{"type":"VALID_UNTIL"},{"type":"QR"},{"type":"ORG_NAME"}]}'::jsonb;
