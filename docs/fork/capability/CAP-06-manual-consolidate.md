# CAP-06 — `/memory-consolidate` (manual consolidation)

| Field | Value |
|---|---|
| **Verdict** | TASKS #12 — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable-with-constraint (transport replaced: command + `handle.compact()` both call `runScopedCompaction`) |
| **Upstream surface** | `src/handlers/auto-consolidate.ts:626` (`registerConsolidateCommand`), core at `:626+` |
| **Fork state today** | `src/scoped/compaction.ts`; `/memory-consolidate` (`src/scoped/maintenance-commands.ts:69`, mounted `entry.ts:811`); `handle.compact()`; provider maps to `MaintenanceResult` |
| **Enablement** | `ctx.complete` (needs the injected LLM callback) |
| **Design record** | `docs/fork/MEMORY-COMPACT-DESIGN.md` |

## 1. What it does

Runs one bounded consolidation pass over this scope's memory and failure stores,
shrinking them back inside their capacity goal. It exists because an overflow
error tells the writer "consolidate manually" — without a call surface that
instruction is unfulfillable.

## 2. Is it applicable to a multi-tenant fork?

**Yes, with a forced substitution.** 接线前(2026-11-27): the upstream entry point
was judged "a TUI `registerCommand` with no consumer", so only `handle.compact()`
was exposed. That judgement was corrected on 2026-12-22 (AGENTS.md: a
`registerCommand` handler is not a forced constraint) — the real constraint is
the transport: upstream's handler reaches
`runDirectMemoryCompletion(ctx.model / ctx.modelRegistry)` and falls through to
`execChildPrompt` (`auto-consolidate.ts:321-450`), neither available in a
tenant. The fork therefore registers the same command name
(`src/scoped/maintenance-commands.ts:69`) whose handler calls the same
`runCompaction` closure as `handle.compact()` — one implementation, two
surfaces; the provider still maps `compact()` to the host's `MaintenanceResult`.
The capability is identical; only the transport differs.

## 3. Fork state today

- `src/scoped/compaction.ts` — `runScopedCompaction({ store, complete, gate, passes })`:
  memory + failure (plus a bound project store as its own `project` pass),
  within-goal no-op, `skipped`/`deferred` semantics.
- `/memory-consolidate` (`src/scoped/maintenance-commands.ts:69`, mounted
  `entry.ts:811`) and `handle.compact()` in `entry.ts` — both call `runCompaction`.
- `capabilities.memoryCompaction` declared (`provider.ts:151`), mapped to the
  host's `MaintenanceResult` (`provider.ts:216+`).
- Upstream `registerConsolidateCommand` is not called directly (its transport is
  unusable); the fork-owned command carries the same name and output shape.

## 4. What is missing

`none` on the fork side. The host-side call surface (`runMemoryMaintenance`)
landed in agent-chat PR #30.

## 5. How to turn it on

Requires `ctx.complete`. Without it, `compact()` reports `skipped` and the
command prints a "no completion capability" notice — the tenant did not receive
an LLM transport, so no consolidation can run. Callable via the handle, the
host port (`capabilities.memoryCompaction`), or the `/memory-consolidate`
command.

## 6. What capability it adds

Before: a tenant at capacity had no way to shrink except waiting for an
automatic pass inside the overflow grace window.
After: one explicit call brings both stores back inside their goal, or says
honestly that it was skipped/deferred.

Measurement face: `tests/scoped/compaction.test.ts` (11 cases; case 5 pins the
overflow-grace loop under `memoryMode: legacy-inject`; cases 10–11 pin the
project pass) and `tests/scoped/commands.test.ts` cases 6–7 (command form).

## 7. How the code implements it

```
handle.compact()
  → await ready                       (capacity must not read an unloaded tenant)
  → projectStore.loadFromDisk()       (when bound; else the pass reads 0 chars)
  → runScopedCompaction({ store, passes, complete, gate })  compaction.ts
       → capacityUsage(target) ≤ capacityGoal(target) ? no-op : consolidateViaCompletion
  → provider.compact() → MaintenanceResult { affected, errors, skipped?, deferred? }

/memory-consolidate (maintenance-commands.ts:69)
  → same runCompaction(onStart)       (one line per target: ✅ / ⏭️ / ❌)
```

Asynchronous-barrier note: `compact()` awaits `ready` first (`entry.ts:504+`);
before the disk load a tenant measures as empty-and-healthy, which would make the
within-goal gate a silent no-op (recorded as R3 in the design).

Upstream files touched: **none**.

## 8. If not supported: why

Not applicable — supported. Both the command and the handle are wired; the
command's transport (injected `complete`) is the only substitution.
