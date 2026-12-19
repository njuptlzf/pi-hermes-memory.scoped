# CAP-45 — Host-designated custom messages count as user input

| Field | Value |
|---|---|
| **Multi-tenant** | applicable-with-constraint (needs a host field to designate types) |
| **Upstream surface** | `src/user-message.ts` (`projectUserMessage`, `userMessageFromEntry`), `MemoryConfig.userMessageCustomTypes` (`types.ts:151`) |
| **Fork state today** | **wired 2026-12-19** — all four call sites pass `config.userMessageCustomTypes` |
| **Enablement** | `ctx.config.userMessageCustomTypes` (upstream `MemoryConfig` field, folded through `foldConfig`) |
| **Verdict** | TASKS #26 (已实现) — pointer only; the fact lives in `TASKS.md`. |
| **Design record** | `docs/fork/UPSTREAM-326-REVIEW.md` §Q3 |

## 1. What it does

Lets a host designate Pi custom message types (native inputs that are not
`role:"user"` messages) as user input. Such messages then count for memory
review turn thresholds, correction detection, flush turn thresholds, and are
indexed into session search — so a host whose UI delivers input as a custom
message does not lose all memory behavior.

## 2. Is it applicable to a multi-tenant fork?

**Applicable with a constraint; wired 2026-12-19.** The projection is a
pure function over entries the fork already receives through `ctx.history.load()`
and `ctx.sessionManager`, with no env, no spawn, no file root.

Gate 1 (provider-swap counterfactual) passes: "a host may decide which input
types carry user intent" is a **policy** restatement that survives a provider
swap — a Redis-vector provider can still decide what counts as user input.

Gate 2 (real consumer) had been the deferral reason: agent-chat HEAD `0ea8bd2`
has zero hits for `userMessageCustomTypes` / `customType`. On 2026-12-19 the
user directed that upstream surfaces are to be wired and all 延后 rows done
(m01314); the row is now 已实现 (TASKS #26).

## 3. Fork state today

Wired 2026-12-19 (`TASKS.md` #26). The four call sites now pass the list:

- `src/scoped/review-flush.ts:99-102` — `conversationParts(ctx, recentMessages,
  userMessageCustomTypes?)` → `collectMessageParts(..., userMessageCustomTypes)`;
  `:144` message_end count via `projectUserMessage(event.message,
  config.userMessageCustomTypes)`; `:165` and `:207` pass the config list.
- `src/scoped/correction.ts:77` — `projectUserMessage(event.message,
  config.userMessageCustomTypes)`; `:103` `collectMessageParts(..., config.userMessageCustomTypes)`.
- `src/scoped/session-search.ts` — `indexCurrentSession` reads
  `dbManager.userMessageCustomTypes` (`session-indexer.ts:195`).
- `src/scoped/tenant-core.ts:157` — `new DatabaseManager(layout.memoryDir, {
  userMessageCustomTypes: config.userMessageCustomTypes })`.

`src/user-message.ts`'s helpers are used unchanged. No upstream file touched.

## 4. What is missing

Nothing — wired. A host sets `ctx.config.userMessageCustomTypes` to get the
behavior.

## 5. How to turn it on

Set `ctx.config.userMessageCustomTypes` (an upstream `MemoryConfig` field,
reached through `ScopedHermesOptions.config` / `foldConfig` at
`tenant-core.ts:95-112`). Passed to all four sites in §3.

## 6. What capability it adds

Before: a host delivering input as a Pi custom message sees no review counting,
no correction detection, no flush threshold, and no session-search hits for that
input. After: the designated types are treated exactly like `role:"user"`
messages at the memory boundary.

Measurement face: the four upstream unit cases in
`tests/store/user-message-projection.test.ts`; new forked seam tests in
`tests/scoped/user-message-types.test.ts` (4 cases).

## 7. How the code implements it

```
ctx.config.userMessageCustomTypes → foldConfig → config
  → review-flush.ts:99-102/:144/:165/:207
  → correction.ts:77/:103
  → session-search.ts  indexCurrentSession → parseSessionManagerSnapshot(session, dbManager.userMessageCustomTypes)
  → tenant-core.ts:157  new DatabaseManager(root, { userMessageCustomTypes: config.userMessageCustomTypes })
  → upstream projectUserMessage / userMessageFromEntry (unchanged)
```

Upstream files touched when implemented: **none** (four fork-owned sites only).

## 8. If not supported: why

Not applicable — wired. The pre-wiring status and blocker live only in git
history; `TASKS.md` #26 carries the current fact.
