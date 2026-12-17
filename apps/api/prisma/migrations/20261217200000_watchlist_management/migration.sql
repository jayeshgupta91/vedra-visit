-- Migration watchlist_management (demo track D2d, ADR-026).
--
-- Why: the security supervisor now manages the watchlist through the API (`watchlist.manage`:
-- add, edit, deactivate/reactivate). An entry may be matched on an ID number, which is stored only
-- as the HMAC (`id_number_hash`, same scheme as visits.id_number_hash) so the gate check can match
-- it. The supervisor still needs to recognise which ID an entry is about, so the masked form (last
-- 4 characters, e.g. `XXXXXX1234`) is kept next to it, exactly like visits.id_number_masked. The
-- full number is never stored (CLAUDE.md rule 5).
--
-- Nullable: entries matched only on a mobile have no ID, and the rows that existed before this
-- migration (seeded/demo) have no masked value to backfill (the hash can't be reversed).
--
-- Grants: none needed. A new column on an existing table; entrygate_app already has DML on
-- `watchlist` through the default privileges set by `npm run db:setup`.

ALTER TABLE "watchlist" ADD COLUMN "id_number_masked" TEXT;

-- Display value only: never longer than the longest ID the API accepts (20) and never empty.
ALTER TABLE "watchlist"
  ADD CONSTRAINT "watchlist_id_number_masked_check"
    CHECK ("id_number_masked" IS NULL OR length("id_number_masked") BETWEEN 4 AND 20);
