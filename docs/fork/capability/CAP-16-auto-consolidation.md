# CAP-16 — Auto-consolidation on overflow

| Field | Value |
|---|---|
| **Verdict** | — (wired) — pointer only; the fact lives in `TASKS.md`. |
| **Multi-tenant** | applicable (needs injected `complete`) |
| **Upstream surface** | `src/handlers/auto-consolidate.ts` (`triggerConsolidation`), store hook `setConsolidator` |
| **Fork state today** | `src/scoped/consolidation.ts`; bound at `entry.ts:471+` |
| **Enablement** | `ctx.complete` + `config.autoConsolidate` / `memoryOverflowStrategy` |
| **Design record** | `docs/fork/P4-TUNING-DESIGN.md`, `MEMORY-COMPACT-DESIGN.md` |

## 1. What it does

When a memory store hits its capacity limit, it compresses existing entries with
one LLM pass instead of rejecting the write — so memory keeps growing inside a
bounded prompt budget.

## 2. Is it applicable to a multi-tenant fork?

**Yes — forced transport substitution.** Upstream triggers through a child
process (`pi.exec`), forbidden in-process. The fork substitutes the host-injected
`complete` callback via the shared `runMemoryOps` runner. The consolidation
semantics (bounded, atomic shrink, structured failure) are reused from upstream's
pure functions.

## 3. Fork state today

- `store.setConsolidator((target, signal) => consolidateViaCompletion(store, {...}))`
  bound once per tenant (`entry.ts:873-879`), first-opener-wins under the pool.
- `memoryOverflowStrategy` read by the store itself (`memory-store.ts:159-160`),
  defaulting from `autoConsolidate`.
- Skips when no `complete` was injected — the tenant degrades to `reject` on
  overflow rather than silently losing the write.

## 4. What is missing

`none` for this record. The policy-only overflow-episode lifecycle sweep
(`MemoryStore.runOverflowSweep`) is a separate sub-surface documented in CAP-47
(authoritative status in `TASKS.md` row #28).

## 5. How to turn it on

`ctx.complete` must be present. Strategy comes from
`config.memoryOverflowStrategy` (`auto-consolidate` default) or
`autoConsolidate: false` → `reject`.

## 6. What capability it adds

Before (without `complete`): an over-capacity write fails.
After: it triggers one bounded LLM consolidation, then the write succeeds.

Measurement face: `tests/scoped/consolidation.test.ts`; eval set 24 cases.

## 7. How the code implements it

```
store.add() → capacityUsage > goal → consolidator(target, signal)
  → consolidateViaCompletion(store, { target, complete, signal })   consolidation.ts
  → runMemoryOps(...) → complete(...) → apply shrink atomically
```

Upstream files touched: **none**.

## 8. If not supported: why

Not applicable — supported when the host injects `complete`.
