# CAP-15 — `/memory-index-sessions` (manual session reindex)

| Field | Value |
|---|---|
| **Verdict** | TASKS #18 — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable-with-constraint (transport replaced: command + `handle.reindexSessions()` both call `reindexScopedHistory`) |
| **Upstream surface** | `src/handlers/index-sessions.ts:32` (`registerIndexSessionsCommand`), unbounded `indexAllSessions` |
| **Fork state today** | `/memory-index-sessions` (`src/scoped/maintenance-commands.ts:156`, mounted `entry.ts:812-815`); `handle.reindexSessions()`; `src/scoped/backfill-gate.ts` |
| **Enablement** | requires `ctx.history` + `tuning.sessionSearch` on |
| **Design record** | `docs/fork/SESSION-REINDEX-DESIGN.md` |

## 1. What it does

Rebuilds this scope's session search index from scratch — the manual, unbounded
path, distinct from the bounded incremental backfill that runs on open.

## 2. Is it applicable to a multi-tenant fork?

**Yes, with a forced substitution.** Upstream's `indexAllSessions` walks a
sessions **directory** (`SESSIONS_DIR`/`AGENT_ROOT`) and opens its own
`DatabaseManager` (`index-sessions.ts:35,45,46`), which a tenant does not have.
The fork reuses the same walk over the host's `history` port instead, exposes it
as `handle.reindexSessions()` (mapped to the host's `reindexHistory()` port +
`MaintenanceResult`), and — since 2026-12-22 — also registers the command itself
(`/memory-index-sessions`, `src/scoped/maintenance-commands.ts:156`), whose
handler calls the same `runSessionReindex` closure. 接线前(2026-11-27): the
command was left unwired as "inert in rpc / no consumer"; that judgement was
corrected (AGENTS.md: a `registerCommand` handler is not a forced constraint).

## 3. Fork state today

- `/memory-index-sessions` (`src/scoped/maintenance-commands.ts:156`, mounted
  `entry.ts:812-815`) — prints per-run counts + database totals, or a notice for
  the missing-capability cases.
- `handle.reindexSessions()` (`entry.ts:621`) — call-time retention, rejects with
  stable codes when history or session-search is absent.
- `src/scoped/backfill-gate.ts` — per-tenant serial gate: an open-time pass drops
  when busy (lossless; the manual pass never drops).
- `capabilities.historyReindex` declared (`provider.ts:159`), mapped to
  `reindexHistory()` (`provider.ts:232`).
- Divergence fix (2026-11-28): the retention cutoff now applies to **both**
  incremental and full modes, matching upstream's `indexChangedSessions`.

## 4. What is missing

`none`. Host-side call surface landed in agent-chat PR #30; the command form
landed 2026-12-22.

## 5. How to turn it on

Requires `ctx.history` (else the call rejects / the command prints
`SCOPED_REINDEX_NO_HISTORY_PORT`) and `tuning.sessionSearch` not disabled (else
`SCOPED_REINDEX_NO_SESSION_SEARCH`). No separate switch — the command and the
handle method are the surfaces.

## 6. What capability it adds

Before: only the bounded incremental pass existed, capped at 50 sessions per
open, so a large history could take many opens to become searchable.
After: one call makes the whole history searchable, retention-guarded so it never
re-adds pruned content.

Measurement face: `searchSessions` after the call —
`tests/scoped/session-reindex.test.ts` (11 cases; case 4 pins the R2 retention
guard end-to-end through `searchSessions`) and `tests/scoped/commands.test.ts`
cases 8–9 (command form).

## 7. How the code implements it

```
handle.reindexSessions()
  → backfillGate (serial; manual never dropped)
  → backfillScopedHistoryOnce({ mode: "full", retentionCutoffMs })
       → history.list() → history.load(id) → indexCurrentSession
       → cursor writeback (merged, transactional)
  → SessionBackfillStats → provider.reindexHistory() → MaintenanceResult

/memory-index-sessions (maintenance-commands.ts:156)
  → same runSessionReindex() → reindexScopedHistory()  (priority gate claim)
```

Upstream files touched: **none**.

## 8. If not supported: why

Not applicable — supported. Both the command and the handle are wired; the
command's transport (injected history port) is the only substitution.
