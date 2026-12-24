# CAP-47 — Policy-only overflow-episode lifecycle sweep

| Field | Value |
|---|---|
| **Verdict** | See `TASKS.md` row #28 — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable-with-constraint — runs in-process on tenant stores; needs host-injected `ctx.complete`, and the project half binds only a host-injected project slug (never `process.cwd()`). |
| **Upstream surface** | `MemoryStore.runOverflowSweep` (`src/store/memory-store.ts:336`, `overflowSweepEnabled` `:229-233`), episode sidecar `.overflow-episodes.json` (`src/store/overflow-episodes.ts`), global sweep inside `createMemoryInitializer` (`src/index.ts:339-347`), project sweep in `bindProjectFromCwd` (`src/index.ts:257-265`), project consolidator + budget (`src/index.ts:221-227,469-475`) |
| **Fork state today** | Wired on branch `feat/overflow-sweep-wiring` (2026-12-24): `src/scoped/overflow-sweep.ts` sweeps `core.scopeStore` and this view's `projectStore` on `session_start` (`entry.ts:683-688`) under shared `backgroundGate`; `projectStore` has per-view consolidator (`entry.ts:891-898`) and `projectCharLimit` budget (`entry.ts:456`). |
| **Enablement** | `ctx.complete` injected + `config.memoryOverflowStrategy` (`"auto-consolidate"`, default) + `memoryMode` = `"policy-only"` (default). |
| **Design record** | `docs/fork/OVERFLOW-SWEEP-DESIGN.md` |

## 1. What it does

Since upstream #284, the policy-only write path never refuses a write for
exceeding `memoryCharLimit` and never runs an LLM pass inline. Instead:

1. A successful mutation calls `settleOverflowEpisode(target)` when
   `overflowSweepEnabled()` is true (`memory-store.ts:229-233,1171-1173`).
   That requires `!capEnforced` (`memoryMode === "policy-only"`),
   `consolidator !== null` and `memoryOverflowStrategy === "auto-consolidate"`.
2. Crossing the target's `charLimit` opens an episode (`openAt: Date.now()`)
   in `<memoryDir>/.overflow-episodes.json`, keyed by
   `getStorageIdentity(target)` (`memory-store.ts:257-282`). Crossings during
   an open episode or inside `cooldownUntil` do not re-arm it.
3. At the session-start lifecycle boundary upstream fires
   `store.runOverflowSweep()` fire-and-forget (`src/index.ts:339-347`, inside
   `createMemoryInitializer`'s once-per-instance `initialize` body, memoised by
   `initialized` in `src/memory-initialization.ts:41-47`), and on a newly bound
   project store (`src/index.ts:257-265`).
4. `runOverflowSweep()` (`memory-store.ts:336-386`) loops `memory` → `user` →
   `failure`, skips closed episodes and episodes younger than
   `overflowGraceMs` (config `overflowGraceMs`, default 180 000 ms =
   `DEFAULT_OVERFLOW_GRACE_MS`, `constants.ts:72`), calls the store's bound
   consolidator, then **closes the episode and stamps
   `cooldownUntil = now + DEFAULT_OVERFLOW_COOLDOWN_MS`** regardless of outcome
   (`memory-store.ts:357-363`), reloading from disk on success (`:375-382`).
   `deferred` (another session holds the lock, #144) is reported as advisory,
   not failure (`:365-368`).

## 2. Is it applicable to a multi-tenant fork?

**Yes.** `runOverflowSweep()` is a pure method on `MemoryStore` — it touches
only `this.memoryDir` (inside the tenant root or a tenant-bound project dir)
and calls the injected consolidator. It never spawns a process, never reads
`process.env` / `os.homedir()`, and never touches Pi's `modelRegistry`.

The transport gap upstream solved with a child prompt (`runAutoConsolidation`)
is already solved in scoped by `consolidateViaCompletion`
(`src/scoped/consolidation.ts:53-88`), which is mounted into `store.setConsolidator`
when `complete` is injected (`entry.ts:875-879`).

Multi-tenant constraints that shape the adapter (all fork-owned, zero upstream
edits):

- **Scope store is shared per tenant core; project store is per view.**
  `core.scopeStore` (`tenant-core.ts:118,165`) is shared across pooled views,
  so its consolidator stays first-opener-wins (`core.consolidatorViews`,
  R3, `entry.ts:873-879`). `projectStore` is constructed per view for that
  view's injected slug (`entry.ts:451-458`), so binding a consolidator on it
  per view cannot rewrite another view's store.
- **`core.backgroundGate` must bound the pass.** Review, flush, correction and
  `compact()` already share `backgroundGate` (`entry.ts:904`). Sweeping
  outside it would race their `runMemoryOps` plans and escape `erase()`'s
  drain (`backgroundGate.onIdle()`, `tenant-core.ts` erase path).
- **`store` layered proxy cannot call `runOverflowSweep`.**
  `layered-store.ts:78-90` throws `LAYERED_STORE_UNROUTED` for any method not
  in its `handlers` map, and `runOverflowSweep` is not routed. The scope sweep
  must therefore target `core.scopeStore` directly. `profileStore` ("user"
  when shared profile is enabled) is never consolidated by design
  (`layered-store.ts:62-64`, `compaction.ts:26-31`) and never arms episodes.

## 3. Fork state today (landed 2026-12-24, branch `feat/overflow-sweep-wiring`)

- Scope and bound project policy-only writes arm episodes on their own stores
  because both now have consolidators (`scopeStore` via `entry.ts:875-879`,
  per-view `projectStore` via `entry.ts:891-898` with upstream `toolTarget`
  mapping `src/index.ts:472`).
- `session_start` (`entry.ts:683-688`) keeps `await ready` and then fires
  `runOverflowSweep()` fire-and-forget (matching upstream `src/index.ts:340-342`).
- Runner (`src/scoped/overflow-sweep.ts`) claims the shared `backgroundGate`
  (waiting on `onIdle()` when contended, checking `isDisposed()` so `erase()`
  drain is never re-entered), runs `core.scopeStore.runOverflowSweep()`, then
  loads `projectStore.loadFromDisk()` and runs `projectStore.runOverflowSweep()`.
  Concurrent calls on the same view share one `pending` promise.
- `projectStore` budget now uses `memoryCharLimit: config.projectCharLimit`
  (`entry.ts:456`, verbatim upstream `src/index.ts:225`), closing the earlier
  unforced drift (decision: align and document).

## 4. What is missing

`none` — implementation detail and remaining boundaries live in `TASKS.md`
row #28 and `docs/fork/OVERFLOW-SWEEP-DESIGN.md`.

## 5. How to turn it on

No new knob: the sweep honors existing `MemoryConfig` fields through the
store's own `overflowSweepEnabled()` / `overflowGraceMs()` gates:

- `ctx.complete` (host-injected completion) — required to bind consolidators.
- `config.memoryOverflowStrategy: "auto-consolidate"` (default) — `"reject"` or
  `"fifo-evict"` disable the sweep inside `MemoryStore`.
- `config.memoryMode: "policy-only"` (default) — cap-enforced mode skips the
  episode path (`capEnforced` true).
- `config.overflowGraceMs` (default 180 000 ms) and
  `config.projectCharLimit` (default `DEFAULT_PROJECT_CHAR_LIMIT`).

## 6. What capability it adds

Before: a policy-only tenant over its memory goal keeps every verbose entry
forever; the advisory on write (`memory-store.ts:528-532`) promises a
lifecycle-boundary consolidation that never arrives.

After: once an episode passes its grace window, the next `session_start`
consolidates the scope store (and the bound project store, when the host bound
a slug) through the injected `complete` and reloads disk state so subsequent
`promptSection` / retrieval renders the shrunk store.

## 7. How the code implements it

Call chain (upstream `MemoryStore` unchanged):

```
memory_add(target=memory|failure, policy-only, over charLimit)
  → MemoryStore.add → runTargetMutation (memory-store.ts:1136-1173)
  → settleOverflowEpisode → .overflow-episodes.json { openAt, cooldownUntil }
next session_start (past grace window)
  → runOverflowSweep (memory-store.ts:336) [core.scopeStore direct, NOT layered facade]
      → consolidator(target) → consolidateViaCompletion
          (src/scoped/consolidation.ts:53, requireShrink: true)
      → close episode + cooldownUntil → loadFromDisk() on success
  → [projectStore only, after projectStore.loadFromDisk()]
      → projectStore.runOverflowSweep() → consolidator with toolTarget "project"
```

## 8. Notes on partial sub-surfaces

- `profileStore` (`"user"` under shared profile): intentionally excluded —
  profile is shared across scopes and capped small, never consolidated
  (`layered-store.ts:62-64`). Local-only deployments without a shared root
  (`profileStore === null`) keep `"user"` on `scopeStore` and follow upstream's
  loop naturally if an episode ever exists there.
- Authoritative status, verdict and re-open condition: `docs/fork/TASKS.md` row #28.
