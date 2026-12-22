/**
 * Manual bounded compaction of the tenant's memory stores (backlog #12).
 *
 * Design: docs/fork/MEMORY-COMPACT-DESIGN.md. One triggered pass that brings
 * the scoped `memory`/`failure` stores — and, when the host bound a project,
 * that view's project store — back inside their capacity goal, reusing
 * `consolidateViaCompletion`: the SAME single-prompt shrink path the
 * overflow-triggered auto-consolidation uses, with the same requireShrink
 * guarantee. No upstream file is touched.
 *
 * Two surfaces share this module and therefore cannot drift:
 *   - `handle.compact()` (+ the provider's `compact()` port) — the host seam.
 *   - `/memory-consolidate` (`./maintenance-commands.ts`) — the user seam.
 *
 * Upstream's own handler behind that command is still NOT reused, and the
 * constraint is the same one the fork has always recorded (forced class,
 * AGENTS.md "Porting upstream behavior"): `triggerConsolidation`
 * (auto-consolidate.ts:321-450) only takes the injected-completion branch when
 * it is handed a `directCtx` with a model (`usesDirectTransport(llmConfig)`);
 * a tenant command context has neither `model` nor `modelRegistry`, so every
 * target would fall through to `execChildPrompt` — a `pi.exec` subprocess an
 * in-process host must never spawn. What is reused is the intent, the target
 * list and the wording; the transport is this module.
 *
 * Boundary rules encoded here:
 *  - the cross-scope profile (`user`) is NEVER a pass. The shared profile is
 *    capped small and never consolidated (entry.ts mount comment,
 *    layered-store.ts: setConsolidator routes to the scope store — mirroring a
 *    consolidator onto the profile would let one scope's model call rewrite
 *    another scope's view of the user). `CompactionTarget` therefore has no
 *    "user" member: it does not compile.
 *  - a store already within goal is a free no-op: no completion is paid
 *    (upstream treats within-goal as a clean no-op, auto-consolidate.ts
 *    returns `{consolidated:true, rounds:0}` without touching the LLM).
 *  - the pass claims the tenant's shared BackgroundGate for its whole run,
 *    so review/flush/correction and a manual compact never interleave writes
 *    on the same store. A busy gate reports `deferred` — retry guidance, not
 *    a failure (mirrors ConsolidationResult.deferred, types.ts:208-214).
 */

import type { MemoryStore } from "../store/memory-store.js";
import type { ConsolidationResult } from "../types.js";
import type { MemoryCompletion } from "./completion-types.js";
import { consolidateViaCompletion } from "./consolidation.js";
import type { BackgroundGate } from "./background-gate.js";

/**
 * The stores a pass may walk. "user" is absent by design — see header.
 * "project" is a tenant-internal axis (backlog #7: `<root>/projects/<slug>`),
 * never a cross-tenant one; upstream consolidates a bound project store too
 * (index.ts:469-475, toolTarget "project"), so the command mirrors it.
 */
export type CompactionTarget = "memory" | "failure" | "project";

export interface CompactionTargetResult {
  target: CompactionTarget;
  /** true when the store is within goal (noop) or the pass actually shrank. */
  consolidated: boolean;
  /** true when nothing needed shrinking — zero LLM cost. */
  noop: boolean;
  error?: string;
}

export interface ScopedCompactionResult {
  /** true when every claimed target pass completed (no-ops count as complete). */
  consolidated: boolean;
  /** the tenant has no completion capability — precondition miss, not failure. */
  skipped?: "no-completion";
  /** a background review/flush/correction holds the gate — retry later. */
  deferred?: boolean;
  targets: readonly CompactionTargetResult[];
}

/** One store to walk, with the target label its entries are read under. */
export interface CompactionPass {
  readonly target: CompactionTarget;
  /** Where this pass reads entries and usage from (scope store / project store). */
  readonly store: MemoryStore;
}

export interface ScopedCompactionOptions {
  complete?: MemoryCompletion;
  gate: BackgroundGate;
  /** the layered facade (routes capacity reads for memory/failure, entry.ts store). */
  store: MemoryStore;
  /**
   * Overrides the default pass list ([memory, failure] on `store`). The entry
   * adds a project pass when the host bound this view to one, so the command
   * and `compact()` walk exactly the same surfaces.
   */
  passes?: readonly CompactionPass[];
  /** handle teardown check between passes (dispose/erase set it). */
  isDisposed: () => boolean;
  signal?: AbortSignal;
  /** Progress hook, called once per pass that will actually cost a completion. */
  onStart?: (target: CompactionTarget) => void;
}

/** The target an entry read/LLM operation runs under for a given pass. */
function entryTargetFor(pass: CompactionPass): "memory" | "failure" {
  // The project store holds a project's MEMORY entries: same tier, different
  // tool-facing label ("project"), exactly as upstream's project consolidator
  // binds it (index.ts:471-473).
  return pass.target === "project" ? "memory" : pass.target;
}

async function passOneTarget(
  options: ScopedCompactionOptions,
  pass: CompactionPass,
): Promise<CompactionTargetResult> {
  if (options.isDisposed()) {
    return { target: pass.target, consolidated: false, noop: false, error: "disposed" };
  }
  if (options.signal?.aborted) {
    return { target: pass.target, consolidated: false, noop: false, error: "aborted" };
  }
  const tier = entryTargetFor(pass);
  const usage = pass.store.capacityUsage(tier);
  const goal = pass.store.capacityGoal(tier);
  if (usage <= goal) {
    return { target: pass.target, consolidated: true, noop: true };
  }
  options.onStart?.(pass.target);
  // consolidateViaCompletion carries requireShrink: a plan that does not
  // shrink is rejected and the store stays untouched (P0 test). One call
  // either converges or reports; re-calling resumes from the on-disk state —
  // chunking the long tail is a mechanism decision that stays inside this
  // module (MEMORY-COMPACT-DESIGN.md R2).
  const result: ConsolidationResult = await consolidateViaCompletion(pass.store, {
    target: tier,
    ...(pass.target === "project" ? { toolTarget: "project" as const } : {}),
    complete: options.complete!,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return {
    target: pass.target,
    consolidated: result.consolidated,
    noop: false,
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

/**
 * One bounded compaction pass over the tenant's stores, sequentially under a
 * single gate claim: a memory pass that shrinks may make the failure pass a
 * no-op under the same tenant budget, and interleaving two completion chains
 * through one gate would defeat its purpose.
 */
export async function runScopedCompaction(
  options: ScopedCompactionOptions,
): Promise<ScopedCompactionResult> {
  if (options.complete === undefined) {
    return { consolidated: false, skipped: "no-completion", targets: [] };
  }
  const passes: readonly CompactionPass[] = options.passes ?? [
    { target: "memory", store: options.store },
    { target: "failure", store: options.store },
  ];
  if (!options.gate.tryStart()) {
    return { consolidated: false, deferred: true, targets: [] };
  }
  try {
    const targets: CompactionTargetResult[] = [];
    for (const pass of passes) {
      targets.push(await passOneTarget(options, pass));
    }
    return {
      consolidated: targets.every((t) => t.consolidated),
      targets,
    };
  } finally {
    options.gate.finish();
  }
}
