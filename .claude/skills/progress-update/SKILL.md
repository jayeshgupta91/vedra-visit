---
name: progress-update
description: Save Entry Gate progress so another Claude session can continue. Use at the end of every task, before stopping a session, when context is getting long, or when the user says "save progress" / "handoff".
---

# Saving progress (handoff)

`docs/PROGRESS.md` is the single source of truth for "where are we". Assume the next reader is a fresh Claude session with **no memory of this conversation**.

## Steps

1. Check what actually changed: `git status --short` and `git diff --stat`. Don't rely on memory alone.
2. Edit `docs/PROGRESS.md`:
   - **Current status** block: build step, overall state, last updated date (YYYY-MM-DD).
   - **Build checklist:** tick (`[x]`) only tasks that are done **and verified**. Mark partly done tasks `[~]` with a note.
   - **Next task:** one concrete instruction, precise enough to start immediately, e.g. "Implement `ConfigResolver.resolve()` in `apps/api/src/modules/config/config-resolver.ts`; tests in `config-resolver.spec.ts`; see SYSTEM_DESIGN §5.2".
   - **Session log:** add an entry at the **top** with:
     - date
     - what was done (files/modules)
     - verification actually run, with its result (e.g. `npm test`: 42 passed)
     - problems found and how they were solved
     - anything left half-finished, with its file path
   - **Blockers / open questions:** add new ones; remove resolved ones.
   - **Known issues / tech debt:** anything shipped with a known gap, plus the related `TODO(step-N)` markers.
3. If a design decision was made, append an ADR to `docs/DECISIONS.md`.
4. If commands, env vars or setup changed, update `docs/SETUP.md` and `.env.example`.
5. Don't commit unless the user asked. If they did, the commit message summarises the session.

## Rules
- Be truthful: "not tested" is better than a false tick.
- Never write secrets into PROGRESS.md.
- Keep the log entry under ~15 lines; details belong in code comments and docs.
