/**
 * Scoped policy-only overflow-episode lifecycle sweep (TASKS #28, upstream #284).
 * Design contract: docs/fork/OVERFLOW-SWEEP-DESIGN.md.
 *
 * Fork-owned composition only — `MemoryStore.runOverflowSweep` and its grace,
 * cooldown and episode-closing semantics are upstream's unchanged
 * (`src/store/memory-store.ts:336-386`). Two tenant-boundary constraints shape
 * this adapter:
 *  1. The scope sweep MUST target `core.scopeStore` directly: when `sharedRoot`
 *     is configured, `handle.store` is a Proxy (`layered-store.ts:78-90`) that
 *     throws `LAYERED_STORE_UNROUTED` for `runOverflowSweep`, and routing it
 *     there could otherwise involve `profileStore`, which is never consolidated.
 *  2. Sweeps share the tenant `BackgroundGate` with review/flush/correction and
 *     `compact()` so an overflow pass never plans from a snapshot that another
 *     pass is concurrently rewriting. Waiters check `isDisposed()` after
 *     `gate.onIdle()` wakes: `eraseTenantCore` sets `core.dbClosed = true` before
 *     draining `backgroundGate` (`tenant-core.ts:308-312`), so a waking waiter
 *     can never re-claim the gate after erase began its drain.
 */

import type { MemoryStore } from "../store/memory-store.js";
import type { BackgroundGate } from "./background-gate.js";

export interface ScopedOverflowSweepDeps {
  /** Core scope store (`core.scopeStore`), never the layered facade. */
  readonly scopeStore: MemoryStore;
  /** This view's bound project store, or null when no slug was injected. */
  readonly projectStore: MemoryStore | null;
  /** Core initial load promise (scope + profile loaded). */
  readonly ready: Promise<unknown>;
  /** Shared per-tenant background slot. */
  readonly gate: BackgroundGate;
  /** True once the core is erasing / closed (`core.dbClosed`). */
  readonly isDisposed: () => boolean;
}

/**
 * Build a per-view sweep runner. Concurrent calls on one view while a run is
 * already in flight share that run (`pending`); later calls run a fresh pass.
 * Never rejects for store/LLM failures — a missed sweep is recoverable on a
 * later `session_start`, never a session failure.
 */
export function createOverflowEpisodeSweep(deps: ScopedOverflowSweepDeps): () => Promise<void> {
  let pending: Promise<void> | null = null;

  const runOnce = async (): Promise<void> => {
    await deps.ready;
    while (!deps.isDisposed()) {
      if (deps.gate.tryStart()) {
        try {
          if (deps.isDisposed()) return;
          await deps.scopeStore.runOverflowSweep().catch(() => {});
          if (deps.projectStore !== null && !deps.isDisposed()) {
            try {
              // `core.ready` loads scope + profile only (`tenant-core.ts:227`),
              // and `consolidateViaCompletion` reads in-memory entries — without
              // this load an on-disk project overflow would report "nothing to
              // consolidate" and still close the episode (same reason as
              // `runCompaction` loading projectStore at `entry.ts:611`).
              await deps.projectStore.loadFromDisk();
              await deps.projectStore.runOverflowSweep();
            } catch {
              // Best effort — project-store load/consolidation never throws out.
            }
          }
        } finally {
          deps.gate.finish();
        }
        return;
      }
      await deps.gate.onIdle();
    }
  };

  return () => {
    if (pending !== null) return pending;
    pending = runOnce().catch(() => {}).finally(() => {
      pending = null;
    });
    return pending;
  };
}
