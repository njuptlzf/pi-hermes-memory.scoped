# CAP-28 — Session retention prune

| Field | Value |
|---|---|
| **Verdict** | TASKS #4 — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable |
| **Upstream surface** | `src/store/session-indexer.ts:680-730` (`pruneOldSessions`, pure DB) |
| **Fork state today** | `src/scoped/session-retention.ts` |
| **Enablement** | `ctx.policy.dataRetentionDays` (outranks `tuning.retentionDays`) |
| **Design record** | `docs/fork/P6-SESSION-MAINTENANCE-DESIGN.md` |

## 1. What it does

Deletes session content older than the configured window from the **memory
layer's** search index, so a data-governance promise ("N-day-old conversation
text is no longer retrievable") is true on the retrieval face.

## 2. Is it applicable to a multi-tenant fork?

**Yes.** The policy is provider-neutral: "old content is no longer retrievable"
can be asserted for any provider. The upstream function is pure DB (no env, no
file, no spawn), so it is reused verbatim.

The promise is scoped to the memory layer: the host still owns its HistoryStore;
the fork only prunes its own mirror.

## 3. Fork state today

- `runScopedSessionRetention(dbManager, retentionDays, ready, isDisposed)`
  (`session-retention.ts`) → `withCorruptionRecovery(() => pruneOldSessions(...))`.
- Kicked off before backfill in `entry.ts:316-317`, only when
  `config.sessionRetentionDays > 0`; default 0 = no task at all.
- `capabilities.dataRetention: true` (`provider.ts:143`, `:175`).
- Eligibility: `session_files.mtime_ms < cutoff` OR
  (`session_files.path IS NULL AND sessions.started_at < cutoff`). Since
  2026-12-19 the fork writes `session_files` (CAP-29), so the first branch is
  the live path for every indexed session.

## 4. What is missing

`none` for the promise. The precise clock (last-activity rather than
session-start) is now fed by `session_files` metadata — wired 2026-12-19, see
CAP-29.

## 5. How to turn it on

`ctx.policy.dataRetentionDays` (policy-first) or `tuning.retentionDays`, folded at
`tenant-core.ts:97`, read at `entry.ts:316`. Default 0 = disabled.

## 6. What capability it adds

Before: the mirror accumulated forever.
After: content past the window is gone from `searchSessions`, verified on that
face.

Measurement face: `searchSessions` (not row counts) —
`tests/scoped/session-maintenance.test.ts` cases 4-9; case 9 pins "the pruned
session is also NOT retrievable via the search index".

## 7. How the code implements it

```
entry open → if (sessionRetentionDays > 0) runScopedSessionRetention(...)
  → await ready → pruneOldSessions(dbManager, days)
  → DELETE messages/sessions for eligible ids (FK-ordered in one transaction)
```

Pruned-but-still-listed sessions stay absent because backfill's equality skip
sees an unchanged cursor; no sentinel is written (P6 §2.3).

Upstream files touched: **none**.

## 8. If not supported: why

Not applicable — supported. The policy is host-facing
(`capabilities.dataRetention`); the mechanism stays provider-private.
