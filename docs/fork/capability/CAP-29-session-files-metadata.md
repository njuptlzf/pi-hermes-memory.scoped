# CAP-29 — `session_files` metadata

| Field | Value |
|---|---|
| **Verdict** | TASKS #4 (已实现) — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable-with-constraint (needs a last-activity signal) |
| **Upstream surface** | `src/store/schema.ts:31` (table); writer `session-indexer.ts:338`; reader/prune `:694-697` |
| **Fork state today** | **wired 2026-12-19** — `src/scoped/session-search.ts:62-86` (`SCOPED_SESSION_FILE_PREFIX`, `markScopedSessionFile`, `indexScopedCurrentSession`); live `:262` / `:272`, backfill `:486` |
| **Enablement** | host `updatedAt` from `ctx.history.list()` (backfill) or the index instant (live); no config knob |
| **Design record** | this file; `TASKS.md` row #4 |

## 1. What it does

Upstream caches each session JSONL file's `path`/`size`/`mtime_ms` so it can (a)
skip re-indexing unchanged files, (b) decide retention by file mtime, (c) avoid
re-indexing pruned files, (d) recognise ephemeral subprocess sessions by "no file
row".

## 2. Is it applicable to a multi-tenant fork?

**Partly — three of four jobs already have tenant equivalents, the fourth was
the gap.** Classification: the upstream path is *forced* (assumes a sessions
directory the tenant replaces), but that is not the whole verdict:

- Incremental skip → already covered by the `updatedAt` cursor + equality skip.
- "Pruned does not come back" → already covered by the cursor/reconcile rules.
- Ephemeral recognition → see CAP-30: in the tenant carrier the predicate
  collapses to a content match and deletes real conversations. Wiring it is a
  data-loss defect.
- Retention **clock** → the one genuine difference: upstream prunes by last file
  modification, the fork prunes by `started_at`. A long session that is still
  active could be pruned early (P6 §R5, accepted as upstream-aligned). The
  2026-12-19 wiring fills `session_files.mtime_ms` from the host's `updatedAt`,
  so the mtime branch is now the live path too.

## 3. Fork state today

Wired 2026-12-19 (`TASKS.md` #4). `src/scoped/session-search.ts`:

- `SCOPED_SESSION_FILE_PREFIX = "scoped-session://"` — synthetic path, the row
  key; `size: 0`, no file is read.
- `markScopedSessionFile(dbManager, sessionId, activityMs)` →
  `upsertSessionFileMetadata(dbManager, path, sessionId, { path, size: 0,
  mtimeMs: Math.trunc(activityMs) })`.
- `indexScopedCurrentSession(...)` wraps `indexCurrentSession(...)` and stamps
  the row. Both live sites (`:262` turn_end, `:272` session_shutdown) and the
  backfill (`:486`, `activityMs = Date.parse(s.updatedAt)`) go through it.
  Every indexed session therefore has a row — which also closes the
  `NOT EXISTS(session_files)` branch CAP-30's predicate relied on.

## 4. What is missing

Nothing — wired as a complete pair: the host's `updatedAt` (backfill) or the
index instant (live) is the last-activity signal; the host summary exposes
`sessionId` + `updatedAt` (agent-chat `memory-provider.ts:87-90`).

## 5. How to turn it on

On by default; no config knob. `session_files` rows are written on both index
paths (`indexScopedCurrentSession`).

## 6. What capability it adds

Retention follows last activity instead of session start, so a still-active
long session is not pruned early.

## 7. How the code implements it

`src/scoped/session-search.ts:54-86` (`SCOPED_SESSION_FILE_PREFIX`,
`markScopedSessionFile`, `indexScopedCurrentSession`) calls
`upsertSessionFileMetadata` (`src/store/session-indexer.ts:278-296`) with the
synthetic path and the activity-derived `mtimeMs`. No upstream file changed
(`upsertSessionFileMetadata` already accepts an injected `metadata`).
Tests: `tests/scoped/session-maintenance.test.ts` cases 10–11 assert the row
path, size 0, mtime = `updatedAt` (not header time), and that the ephemeral
prune stays a no-op.

## 8. Why the old deferral was re-opened

The 2026-12-19 user direction (m01314) re-opened this row: "upstream有的我们也要有。
延后的都做". The old re-open conditions are kept in git history; the row's
`接线前(2026-12-19)` text records the pre-wiring state.
