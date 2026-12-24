# OVERFLOW-SWEEP-DESIGN — Policy-only overflow-episode lifecycle sweep

Status: implementation contract for TASKS #28 (`→ TASKS #28`). Fork-owned only;
zero edits to `src/store/`, `src/tools/`, `src/handlers/` or any upstream file.

## 1. Goal and upstream source of truth

Upstream #284 made the policy-only write path (`memoryMode: "policy-only"`,
`MemoryConfig` default in `src/config.ts:91`) non-blocking on overflow: instead of
running an LLM pass inside `memory_add`, `MemoryStore.settleOverflowEpisode`
(`src/store/memory-store.ts:257-282`) records an open episode `{ openAt,
cooldownUntil }` in `<memoryDir>/.overflow-episodes.json` whenever a target's
encoded `charCount` exceeds `charLimit` and `overflowSweepEnabled()`
(`memory-store.ts:229-233`: `!capEnforced && consolidator !== null &&
memoryOverflowStrategy() === "auto-consolidate"`, defaults `memoryMode` `"policy-only"`,
`memoryOverflowStrategy` `"auto-consolidate"` at `src/config.ts:91,105`).

Upstream fires the actual consolidation at lifecycle boundaries only:

1. **Global store**: inside `createMemoryInitializer`'s once-per-extension-instance
   `initialize` body (`src/index.ts:339-347`, guarded by `initialized` in
   `src/memory-initialization.ts:41-47`): fire-and-forget `store.runOverflowSweep()`.
2. **Newly bound project store**: in `bindProjectFromCwd` once per newly created
   `projectStore` (`src/index.ts:257-265`, after `projectLoad` at `:255`).
3. **Project store setup**: `createProjectStore` constructs the store with
   `memoryCharLimit: config.projectCharLimit` (`src/index.ts:223-227`) and binds a
   consolidator mapping `target === "memory" ? "project" : target` as the
   tool-facing label (`src/index.ts:469-475`, specifically `:472`).

`MemoryStore.runOverflowSweep()` (`src/store/memory-store.ts:336-386`, result type
`OverflowSweepResult` at `:72-83`):
- Loops `["memory", "user", "failure"]`, skips stores where `overflowSweepEnabled()`
  is false (`:338`), skips missing/closed episodes (`:343-347`) and episodes
  younger than `overflowGraceMs()` (`:350`; config `overflowGraceMs`, default
  `DEFAULT_OVERFLOW_GRACE_MS = 180000` at `src/constants.ts:72`).
- Calls `this.consolidator!(target)` (`:353`), then unconditionally closes the
  episode and stamps `cooldownUntil = now + overflowCooldownMs()` (`:357-363`,
  cooldown `DEFAULT_OVERFLOW_COOLDOWN_MS = 30 * 60 * 1000` at `constants.ts:80`).
- `deferred` is counted separately as advisory (`:365-369`); on `consolidated`
  reloads via `this.loadFromDisk()` (`:376-377`; `loadFromDisk` at `:390`).

## 2. Scoped gap and forced constraints

Facts established from code (pre-change `entry.ts` line numbers):

- `store.setConsolidator` at `src/scoped/entry.ts:851-855` routes to
  `core.scopeStore` (`src/scoped/layered-store.ts:68-70`), which passes
  `overflowSweepEnabled()`. Policy-only scope writes already arm episodes in
  `<layout.memoryDir>/.overflow-episodes.json` (`layout.memoryDir` =
  `<storageRoot>/memory`, `src/scoped/roots.ts:127`).
- `pi.on("session_start")` at `entry.ts:664-666` only `await ready`. Nothing in
  `src/scoped/` calls `runOverflowSweep()`: episodes stay open forever.
- `projectStore` (`entry.ts:448-451`, dir `<layout.projectsRoot>/<slug>` =
  `<storageRoot>/memory/projects/<slug>`, `roots.ts:132`) has three gaps vs upstream:
  (a) no `memoryCharLimit: config.projectCharLimit` (`entry.ts:451`); unforced drift
  by the AGENTS.md §Porting table because no forced constraint prevents reading
  `config.projectCharLimit` (`capacityGoal("memory")` → `charLimit("memory")` reads
  `config.memoryCharLimit` at `memory-store.ts:160-173`);
  (b) no `setConsolidator` on `projectStore`, so `overflowSweepEnabled()` is false;
  (c) `core.ready` loads only `scopeStore` and `profileStore`
  (`src/scoped/tenant-core.ts:227`). Without loading `projectStore` before its
  sweep, `consolidateViaCompletion` reads `getMemoryEntries()` (`src/scoped/consolidation.ts:35,62-63`),
  sees `[]` and returns `"nothing to consolidate"` — which `runOverflowSweep`
  still counts as `failed` while closing and cooling down the episode (`memory-store.ts:357-373`).
- Layered facade cannot run the sweep: `createLayeredStore` returns a `Proxy`
  (`src/scoped/layered-store.ts:78-90`) whose getter throws
  `LAYERED_STORE_UNROUTED` for any property missing from `handlers` (`:82-87`).
  `runOverflowSweep` is not in `handlers`. Routing it on the facade would
  introduce a fork-only method surface when `core.scopeStore` (`tenant-core.ts:53`)
  is directly available. `profileStore` is intentionally never consolidated
  (`layered-store.ts:62-64`), and never arms episodes because `setConsolidator`
  never touches it.

Why no forced constraint exists here: `runOverflowSweep` and `setConsolidator` are
plain in-process methods on `MemoryStore`, and `consolidateViaCompletion`
(`src/scoped/consolidation.ts:53-88`) already supplies the scoped transport via
host-injected `complete` with `requireShrink: true` (`consolidation.ts:82`) and
`projectStore: store` + `expectedTarget: "project"` when `toolTarget === "project"`
(`consolidation.ts:77,83`). Reuse unchanged — zero upstream edits.

## 3. Concrete call chain and module contract

### 3.1 New fork-owned module `src/scoped/overflow-sweep.ts`

```ts
export interface ScopedOverflowSweepDeps {
  readonly scopeStore: MemoryStore;        // MUST be core.scopeStore, never layered store
  readonly projectStore: MemoryStore | null;
  readonly ready: Promise<unknown>;        // core.ready (scope + profile loaded)
  readonly gate: BackgroundGate;           // src/scoped/background-gate.ts:15-26
  readonly isDisposed: () => boolean;      // dbClosed (entry.ts:500) → core.dbClosed
}
export function createOverflowEpisodeSweep(deps: ScopedOverflowSweepDeps): () => Promise<void>
```

Returned runner (`run`, de-duplicated per view while in flight via a `pending`
promise so two rapid `session_start` events on one view never queue two passes):
1. `await deps.ready` (episodes/entries exist on disk; `ready` is already settled
   at the `session_start` call site, so this is a no-op there).
2. Claim `deps.gate` (`BackgroundGate` is a `tryStart()`/`finish()`/`onIdle()`
   single-slot guard, `src/scoped/background-gate.ts:15-52`):
   ```ts
   while (!deps.isDisposed()) {
     if (deps.gate.tryStart()) {
       try {
         if (deps.isDisposed()) return;
         await deps.scopeStore.runOverflowSweep().catch(() => {});
         if (deps.projectStore !== null && !deps.isDisposed()) {
           try {
             await deps.projectStore.loadFromDisk();
             await deps.projectStore.runOverflowSweep();
           } catch { /* best effort: load/consolidate failure never escapes */ }
         }
       } finally {
         deps.gate.finish();
       }
       return;
     }
     await deps.gate.onIdle();
   }
   ```
   - **Why loop on `onIdle()` instead of dropping when `tryStart()` returns false**:
     a session that opens while a startup review or compact holds the gate still
     gets its lifecycle sweep once the slot frees, instead of silently skipping
     until some future session. Concurrent pool views that both trigger a sweep
     serialize; the second finds episodes already closed/cooled by the first and
     pays zero LLM calls.
   - **Why this is race-free against `erase()`**: `eraseTenantCore` sets
     `core.dbClosed = true` *before* awaiting `drainGates(core)`
     (`src/scoped/tenant-core.ts:308-312`, `drainGates` at `:296-300` waits
     `backgroundGate.onIdle()`). A holder is inside `onIdle()`'s `while (taken)`
     condition and is drained; a waiter wakes on `onIdle()` and checks
     `!deps.isDisposed()` before calling `tryStart()`, so it never re-claims the
     gate after `erase()` started draining.
   - **Why `loadFromDisk()` before project sweep**: mirrors the established
     pattern in `runCompaction` (`entry.ts:618-630`). `MemoryStore` mutations are
     atomic write-through (`memory-store.ts:997` temp+rename inside `memoryDir`),
     so disk is authoritative and reloading never drops unsaved state.

### 3.2 `src/scoped/entry.ts` wiring (`mount()` and construction)

Fields that bypass a normal config object and must be passed explicitly at mount:

1. `projectStore` constructor (`entry.ts:451-458`, `memoryCharLimit` at `:456`) — pass
   `memoryCharLimit: config.projectCharLimit` alongside `...config` and
   `memoryDir: path.join(layout.projectsRoot, project)` (verbatim upstream shape
   `src/index.ts:223-227`).
2. Runner construction after `complete` (`entry.ts:478-481`) and `dbClosed`
   (`entry.ts:500`) are defined — landed at `entry.ts:611-617`:
   ```ts
   const runOverflowSweep = complete === undefined ? null : createOverflowEpisodeSweep({
     scopeStore: core.scopeStore,
     projectStore,
     ready,
     gate: backgroundGate,
     isDisposed: dbClosed,
   });
   ```
   `core.scopeStore`, `ready`, `backgroundGate` come from `core` (`tenant-core.ts:53,63,227`).
   `complete` is `guardCompletion(options.complete, ...)` (`entry.ts:478`) — the
   guarded callback, matching review/flush/correction and `setConsolidator`.
3. `session_start` handler (`entry.ts:683-688`) — keep `await ready` (preserves
   existing contract that `session_start` completion means scope/profile loaded)
   and kick off fire-and-forget without blocking first prompt (upstream does the
   same at `src/index.ts:340-342`):
   ```ts
   pi.on("session_start", async () => {
     await ready;
     if (runOverflowSweep !== null) void runOverflowSweep().catch(() => {});
   });
   ```
   Notes inside `OverflowSweepResult` are advisory (`memory-store.ts:82`); they are
   intentionally not written to `console` in a tenant process.
4. Project consolidator binding inside `mount()`'s `if (complete !== undefined)`
   block (`entry.ts:866`), **outside** `if (core.consolidatorViews === 0)` (that
   guard at `:873` exists only because `scopeStore` is shared across pooled views;
   `projectStore` is constructed per view at `:451-458`). Landed at
   `entry.ts:891-898`:
   ```ts
   projectStore?.setConsolidator((target, signal) =>
     consolidateViaCompletion(projectStore, {
       target,
       toolTarget: target === "memory" ? "project" : target,
       complete,
       signal,
     }),
   );
   ```
   `toolTarget` mapping matches upstream `src/index.ts:471-473`. In
   `consolidateViaCompletion`, `toolTarget: "project"` triggers
   `projectStore: store` (`consolidation.ts:77`) so `applyReviewOperations`
   accepts `"project"` operations (`src/handlers/review-memory-ops.ts:558-569`)
   and `requireShrink: true` (`consolidation.ts:82`) guarantees atomic shrink.
   `signal` is the store's per-run `AbortSignal` passed by `runOverflowSweep`.

## 4. Full impact surface

| File | Change | Callers / consumers affected |
|---|---|---|
| `src/scoped/overflow-sweep.ts` | **New** — `createOverflowEpisodeSweep(deps)` factory | Imported only by `src/scoped/entry.ts` and `tests/scoped/overflow-sweep.test.ts` |
| `src/scoped/entry.ts` | Add import; `memoryCharLimit: config.projectCharLimit` on `projectStore` ctor; `runOverflowSweep` runner const; `session_start` fire-and-forget call; `projectStore.setConsolidator` inside `mount()` | `createScopedHermesMemory` / `openScopedHermesMemory` (`entry.ts` factory → `openWithRoots`) — all consumers (`src/scoped/provider.ts` `open`, direct `openScopedHermesMemory` callers, `mount(pi)` hosts) |
| `tests/scoped/overflow-sweep.test.ts` | **New** — behavior tests via `createScopedHermesMemory` + `mount` + emitted `session_start` | CI / `npm test` |
| `docs/fork/TASKS.md`, `CAPABILITY-INDEX.md`, `capability/CAP-47-overflow-episode-sweep.md`, `capability/CAP-16-auto-consolidation.md`, `REGISTRATION-SURFACE.md`, `divergences.json` | Status flip `可接` → `已实现` (row 28), index pointer + remove Not-wired row, A2c/A2d `已接`, divergences entries for 3 new paths | CI rules ⑥–⑫ in `tests/fork/docs-sync.test.ts` and `npm run upstream:check:ci` |

Unchanged signatures and untouched callers:
- `MemoryStore.runOverflowSweep()` signature/behavior — unchanged (zero upstream files).
- `consolidateViaCompletion(store, options)` signature — unchanged (`src/scoped/consolidation.ts:53`);
  other callers (`entry.ts:854`, `compaction.ts`, tests) untouched.
- `BackgroundGate` interface — unchanged; no changes to `review-flush.ts`, `correction.ts`, `compaction.ts`.
- Layered `store` facade (`src/scoped/layered-store.ts`) — untouched; `runOverflowSweep`
  deliberately not added to its `handlers` (keeps profile out and avoids facade surface growth).
- `handle` public interface `ScopedHermesHandle` (`entry.ts:343-369`) — unchanged.

## 5. Change risks and default-value decisions

1. **Default-value change on project budget (`projectCharLimit`) — decision: `align and document`.**
   `DEFAULT_MEMORY_CHAR_LIMIT = 5000` and `DEFAULT_PROJECT_CHAR_LIMIT = 5000`
   (`src/constants.ts:14,18`), so a tenant with default config sees **no** change.
   A tenant whose host sets `config.projectCharLimit` differently from
   `memoryCharLimit` previously had that setting silently ignored on project
   stores (it reported `memoryCharLimit` via `capacityGoal` and measured overflow
   against the wrong goal). Aligning to upstream `src/index.ts:225` makes the
   existing `projectCharLimit` config field honored — same class as the
   AGENTS.md "a config field left unread / switch nobody reads" defect rule.
2. **Fire-and-forget sweep vs first-turn tool calls**: a `session_start` sweep
   runs in background and reloads scope store on success (`memory-store.ts:377`).
   Reload happens after atomic disk write; concurrent `memory_add` during the
   completion window is protected inside `runMemoryOps`/`applyReviewOperations`
   by upstream's mutation lock and shrink-only check (`requireShrink: true`), and
   the shared `backgroundGate` serializes it against review/flush/correction
   (`entry.ts:904` `setupScopedReviewFlush` and shared `backgroundGate`).
3. **Episode closes even on failed/deferred consolidation** (`memory-store.ts:357-373`):
   inherited upstream behavior (#144/#284), not changed here — a store that stays
   over goal will not re-arm until cooldown (`30` min) expires and a write crosses
   the goal again. Intentional upstream anti-loop design.
4. **`user` episodes on scope store**: when `sharedRoot` is null, `profileStore` is
   null and `layered-store.ts` routes `user` to `scopeStore`, which does have a
   consolidator — `runOverflowSweep` loops `user` too (`memory-store.ts:340`), with
   `target: "user"` passed through `consolidateViaCompletion` (no `project` label),
   matching upstream. When `sharedRoot` is set, `user` lives on `profileStore`
   (no consolidator, never arms episodes) and scope-store `user` episodes never
   exist. Profile is never swept directly.
5. **Cleanup / Windows locks**: tests `await` episode closure before `handle.dispose()`
   so `afterEach` never races an in-flight `runMemoryOps` write against
   `fs.rmSync`. No new long-lived handles are opened (`runOverflowSweep` uses
   existing store/lock paths).
6. **Grace window & advisory notes**: `overflowGraceMs` (default 180 000 ms) is
   honored by `MemoryStore` itself (`memory-store.ts:350`), not re-implemented in
   the adapter — zero literal threshold duplication. Notes are not logged to
   `console` (tenant host owns logging/observability, AGENTS.md).

## 6. Test matrix (`tests/scoped/overflow-sweep.test.ts`)

| # | Case | Assertion |
|---|---|---|
| T1 | Scope policy-only overflow arms an episode; after grace passes, `session_start` consolidates and reloads | `complete` called once; merged entry in `getMemoryEntries()` and on-disk `MEMORY.md`; episode `openAt: null`, `cooldownUntil > Date.now()` |
| T2 | Episode still inside `overflowGraceMs` at `session_start` | `complete` not called; episode stays `openAt !== null` |
| T3 | Project store budget and sweep with `project` slug + `projectCharLimit` different from `memoryCharLimit` | `handle.projectStore.capacityGoal("memory") === projectCharLimit`; project write arms project sidecar, **not** scope sidecar; after backdating, `session_start` consolidates project store with `"project"`-target ops, leaves scope entries untouched, and reloads `projectStore.getMemoryEntries()` (proving `loadFromDisk()` ran) |
| T4 | Layered store (`sharedRoot` set) scope sweep uses `core.scopeStore` directly, never throws `LAYERED_STORE_UNROUTED` and never sweeps `profileStore` | `session_start` completes; scope shrunk; `profileStore` entries unchanged; profile dir has no `.overflow-episodes.json` |
| T5 | No `complete` injected | Policy-only write succeeds, no consolidator bound so `overflowSweepEnabled()` false (no episode armed); `session_start` clean, scope entries unchanged |
| T6 | `backgroundGate` busy at `session_start` | Sweep waits for slot rather than dropping or racing; once released, episode consolidates |
| T7 | `project` slug absent | Only scope swept; no `projectsRoot` side effects; scope overflow still consolidated |
