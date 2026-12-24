# Capability index — router, not a source

> Fork-owned file. **This file does not decide anything.** It maps a capability
> name to the two places that do: the `TASKS.md` row (status, scheduling,
> re-open condition) and the `capability/CAP-NN-*.md` record (implementation
> detail: `file:line`, call chain, risks, tests).
>
> The single authority for status is [`TASKS.md`](TASKS.md) — AGENTS.md
> §"Where work is tracked". A CAP record **never** adjudicates status; a status
> cell here is a pointer (`→ TASKS #4`), not a verdict. If a pointer and its
> target disagree, the target is right and the pointer is a bug.
>
> Rules for wiring at all live in [`WIRING-CONTRACT.md`](WIRING-CONTRACT.md) and
> [`WIRING-RATIONALE.md`](WIRING-RATIONALE.md).

Last reconciled: 2026-12-24 on base `4339d04` (#28 overflow-episode sweep wired; previous sync 2026-12-20 at `7b505ef`), fork line `0.13.0-scoped.4`,
upstream base `0.13.0` (upstream `0.13.1` absorbed 2026-12-20 with no fork
version bump — archived in `UPSTREAM-0131-REVIEW.md`).

## How to read this

- **Where the verdict lives** points at the authoritative row. `wired` items are
  in TASKS §Done; `rejected` / `deferred` / `planned` items are rows in TASKS
  §Backlog. A `—` means the capability is wired and needs no backlog row.
- **Multi-tenant** is a property of the capability, not a status:
  `applicable` / `applicable-with-constraint` / `not-applicable`. It is stable and
  may be restated here.
- **Enablement** answers "what turns it on" — also stable.
- Never add a verdict, a re-open condition or a "why not" paragraph to this file.
  Those belong to the TASKS row. This file stays a one-line-per-capability map.

## The table

### Tools

| Capability | Record | Where the verdict lives | Multi-tenant | Enablement |
|---|---|---|---|---|
| `memory_add` / `memory_replace` / `memory_remove` | [CAP-01](capability/CAP-01-memory-write-tools.md) | — (wired) | applicable | always on |
| `memory_search` | [CAP-02](capability/CAP-02-memory-search.md) | — (wired) | applicable | always on |
| `session_search` | [CAP-03](capability/CAP-03-session-search.md) | → TASKS #3 | applicable-with-constraint | `tuning.sessionSearch` + `ctx.history` |
| `skill_manage` | [CAP-04](capability/CAP-04-skill-manage.md) | → TASKS #1 | applicable-with-constraint | `config.skillsEnabled` |
| shared tool-result renderer | [CAP-05](capability/CAP-05-tool-result-renderer.md) | — (wired) | applicable | none |

### Commands and their rpc equivalents

| Capability | Record | Where the verdict lives | Multi-tenant | Enablement |
|---|---|---|---|---|
| `/memory-consolidate` command + `handle.compact()` | [CAP-06](capability/CAP-06-manual-consolidate.md) | → TASKS #12 | applicable-with-constraint | `ctx.complete` |
| `/memory-insights` | [CAP-07](capability/CAP-07-memory-insights-command.md) | → TASKS #10 (已实现) | applicable | — |
| `/memory-skills` + `skill_manage` + `handle.listSkills()` | [CAP-08](capability/CAP-08-memory-skills-command.md) | → TASKS #11 (已发布) | applicable-with-constraint | `config.skillsEnabled` |
| `/memory-interview` | [CAP-09](capability/CAP-09-memory-interview-command.md) | → TASKS #13 (已实现) | applicable | — |
| `/memory-switch-project` | [CAP-10](capability/CAP-10-switch-project-command.md) | → TASKS #14 (已实现) | listing applicable-with-constraint (forced lines only) · switching not-applicable (no upstream surface) | `ScopedHermesOptions.project` (host-injected slug) |
| `/learn-memory-tool` | [CAP-11](capability/CAP-11-learn-memory-command.md) | → TASKS #15 (已实现) | applicable | — |
| `/memory-sync-markdown` | [CAP-12](capability/CAP-12-sync-markdown-command.md) | → TASKS #16 | not-applicable | — |
| `/memory-preview-context` | [CAP-13](capability/CAP-13-preview-context-command.md) | → TASKS #17 (已实现) | applicable | — |
| `/memory-pin` | [CAP-14](capability/CAP-14-memory-pin-command.md) | → TASKS #9 (已实现；模型写面 forbidden) | applicable (user write) | `config.standingInstructionsEnabled` |
| `/memory-index-sessions` command + `handle.reindexSessions()` | [CAP-15](capability/CAP-15-index-sessions-command.md) | → TASKS #18 | applicable-with-constraint | `ctx.history` |

### Background capabilities

| Capability | Record | Where the verdict lives | Multi-tenant | Enablement |
|---|---|---|---|---|
| auto-consolidation on overflow | [CAP-16](capability/CAP-16-auto-consolidation.md) | — (wired) | applicable | `ctx.complete` + `memoryOverflowStrategy` |
| overflow-episode lifecycle sweep (policy-only) | [CAP-47](capability/CAP-47-overflow-episode-sweep.md) | — (wired, `TASKS.md` row #28) | applicable | `ctx.complete` + `memoryOverflowStrategy` (`auto-consolidate`) |
| background review | [CAP-17](capability/CAP-17-background-review.md) | → TASKS #6 | applicable | `config.reviewEnabled`, `nudgeInterval` |
| session flush at shutdown | [CAP-18](capability/CAP-18-session-flush.md) | → TASKS #25 | applicable | `flushOnShutdown`, `flushMinTurns`, `flushRecentMessages` |
| correction detection | [CAP-19](capability/CAP-19-correction-detection.md) | → TASKS #5 | applicable | `config.correctionDetection` |
| session backfill | [CAP-20](capability/CAP-20-session-backfill.md) | → TASKS #4 | applicable-with-constraint | `ctx.history` + `tuning.sessionSearch` |
| live session index | [CAP-21](capability/CAP-21-live-session-index.md) | → TASKS #3/#4 | applicable | `tuning.sessionSearch` |

### Storage and policy

| Capability | Record | Where the verdict lives | Multi-tenant | Enablement |
|---|---|---|---|---|
| extended memory store (`memories`) | [CAP-22](capability/CAP-22-extended-memory-store.md) | — (wired) | applicable | always on |
| FTS5 mirror + query normalization | [CAP-23](capability/CAP-23-fts5-mirror.md) | — (wired) | applicable | always on |
| per-turn automatic retrieval | [CAP-24](capability/CAP-24-auto-retrieval.md) | — (wired) | applicable | `options.autoRetrieve` (opt-out) |
| secret / injection scanning on write | [CAP-25](capability/CAP-25-write-scanning.md) | — (wired) | applicable | always on |
| failure injection + failure aging | [CAP-26](capability/CAP-26-failure-injection.md) | — (wired) | applicable | `failureInjectionEnabled`, `failureInjectionMaxAgeDays` |
| recovery sidecar convergence | [CAP-27](capability/CAP-27-recovery-maintenance.md) | → TASKS #4 | applicable-with-constraint | runs in `ready` |
| session retention prune | [CAP-28](capability/CAP-28-session-retention.md) | → TASKS #4 | applicable | `ctx.policy.dataRetentionDays` |
| `session_files` metadata | [CAP-29](capability/CAP-29-session-files-metadata.md) | **→ TASKS #4** (已实现) | applicable-with-constraint | — |
| ephemeral review-session prune | [CAP-30](capability/CAP-30-ephemeral-prune.md) | **→ TASKS #4** (不做) | not-applicable | — |

### Platform, contract and lifecycle

| Capability | Record | Where the verdict lives | Multi-tenant | Enablement |
|---|---|---|---|---|
| completion injection (`ctx.complete`) | [CAP-31](capability/CAP-31-completion-contract.md) | — (wired) | applicable | pass `ctx.complete` |
| history port (`ctx.history`) | [CAP-32](capability/CAP-32-history-port.md) | — (wired) | applicable | pass `ctx.history` |
| tuning passthrough | [CAP-33](capability/CAP-33-tuning-passthrough.md) | → TASKS #21/#22 | applicable | `ctx.tuning` |
| standing instructions injection | [CAP-34](capability/CAP-34-standing-instructions.md) | → TASKS #8 | applicable | `standingInstructionsEnabled` |
| cross-scope user profile | [CAP-35](capability/CAP-35-shared-profile.md) | — (wired) | applicable | `ctx.sharedRoot` |
| project memory axis | [CAP-36](capability/CAP-36-project-axis.md) | **→ TASKS #7** (已实现) | applicable-with-constraint | `ScopedHermesOptions.project` |
| prompt modes / `legacy-inject` | [CAP-37](capability/CAP-37-prompt-modes.md) | **→ TASKS #19** (不做) | not-applicable | — |
| tenant pool (shared core, views) | [CAP-38](capability/CAP-38-tenant-pool.md) | → TASKS #23 | applicable | always on |
| `session.compact()` port | [CAP-39](capability/CAP-39-compaction-port.md) | → TASKS #12 | applicable | `ctx.complete` |
| `session.reindexHistory()` port | [CAP-40](capability/CAP-40-history-reindex-port.md) | → TASKS #18 | applicable | `ctx.history` |
| data retention policy | [CAP-41](capability/CAP-41-data-retention-policy.md) | → TASKS #4 | applicable | `ctx.policy` |
| observability metrics | [CAP-42](capability/CAP-42-observability.md) | — (wired) | applicable | `ctx.onMetric`, `ctx.traceId` |
| skill discovery / migration (**split**) | [CAP-43](capability/CAP-43-skill-discovery.md) | **→ TASKS #2** (已实现: discovery / 不做: migration) | discovery applicable-with-constraint · migration redundant (F3) | discovery: `pi.on("resources_discover")` → `{ skillPaths: [layout.skillsDir] }` gated by `skillsEnabled` |
| startup migration / repair | [CAP-44](capability/CAP-44-startup-migration.md) | **→ TASKS #20** (不做) | not-applicable | — |
| host-designated custom message types as user input | [CAP-45](capability/CAP-45-custom-message-types.md) | **→ TASKS #26** (已实现) | applicable-with-constraint | `ctx.config.userMessageCustomTypes` |
| `projectSkillsLocation: "home" / "repo"` (**split**) | [CAP-46](capability/CAP-46-project-skills-location.md) | **→ TASKS #27** (不做: repo / 已生效: home) | home applicable · repo not-applicable | `ctx.config.projectSkillsLocation` (`"home"` default; `"repo"` dormant in tenant) |

## Not wired — go to the backlog, not here

Anything not wired has **one** authoritative row in
[TASKS.md §Backlog](TASKS.md), where the constraint and the re-open condition are
written. Do not restate them here. Current not-wired capabilities and their rows:

| Capability | TASKS row | One-word state |
|---|---|---|
| ephemeral review-session prune | #4 | 不做 |
| `/memory-sync-markdown` | #16 | 不做 |
| prompt modes / `legacy-inject` | #19 | 不做 |
| startup migration / repair | #20 | 不做 |
| `projectSkillsLocation` ("repo" half) | #27 | 不做 |

This list is a **navigational checklist only** — the row is the fact. If a row
and this table disagree, the row wins.

## What each record must answer

See [`capability/CAP-00-TEMPLATE.md`](capability/CAP-00-TEMPLATE.md): what it
does · whether the tenant model allows it (forced / drift / additive /
not-applicable) · the fork's current state with `file:line` · the concrete gap ·
the enablement knob and where it is read · the capability gained and the face it
is measured on · the implementation chain · and, when not supported, the exact
constraint (linking the TASKS row rather than restating the verdict).

## Adding a new upstream capability

1. Diff the upstream capability surface (`src/tools/`, `src/handlers/`,
   `src/index.ts` `pi.on(...)`, new `MemoryConfig` fields).
2. **Write the TASKS row first** — status, constraint, re-open condition. That is
   the authority; everything else points at it.
3. Create `capability/CAP-NN-<slug>.md` from the template. Implementation detail
   and the wiring sites; no status adjudication.
4. Add one line to the table above, in the right group, with a link and a
   `→ TASKS #NN` pointer. If the capability is not wired, also add it to the
   "Not wired" checklist.
5. Register the new markdown file in `docs/fork/divergences.json` (`status:
   applied`, reason "fork-owned capability record") — the CI gate rejects an
   unregistered file, including docs.
6. Run `npm run upstream:check:ci` and `npx tsx --test tests/fork/docs-sync.test.ts`.

## Relationship to the deep design records

Eleven capabilities have a pre-existing deep record (`SKILLS-WIRING-DESIGN`,
`P4-TUNING-DESIGN`, `P5-STANDING-DESIGN`, `P6-SESSION-MAINTENANCE-DESIGN`,
`P7-FLUSH-KNOBS-DESIGN`, `SESSION-SEARCH-DESIGN`, `SESSION-BACKFILL-DESIGN`,
`SESSION-REINDEX-DESIGN`, `MEMORY-COMPACT-DESIGN`, `P2-OBSERVABILITY-DESIGN`,
`TENANT-POOL-DESIGN`). Those remain the implementation contract (call chains,
impact surface, risks, tests). The CAP record is the capability-level summary and
links to them; where a fact appears in both, the deep record wins.

## Known gaps in this router (honest state)

- The "Where the verdict lives" column is maintained by hand, but **drift is
  machine-gated**: `tests/fork/docs-sync.test.ts` rules ⑥/⑦/⑧ check that each
  `→ TASKS #NN` points at a real backlog row, that "Not wired" states agree with
  the backlog, and that every CAP record's `**Verdict**` matches the index. A
  wrong pointer fails CI on the PR that introduces it. Rule ⑨ covers the other
  half of the same disease: a row whose Status says shipped while its
  description still says "not mounted" fails unless the old text is marked as
  history (`接线前(date): … 现状: …`). #1/#5/#8 were exactly that and were fixed
  in the same change.
- Several capabilities share one TASKS row (#4 covers `session_files`,
  ephemeral prune, retention and recovery). That is deliberate — they were
  assessed together — but it means "one capability, one row" is a target, not the
  current state.
- `TASKS.md` now has **one** state column: the old backlog table and the
  separate verdict table were merged on 2026-12-09 (the verdict table held only
  copies — the reasoning behind them already lives in the CAP records and the
  `*-DESIGN.md` contracts). Rule ⑤ checks the Summary sentence against that
  column in both directions; rule ⑦ reads the same column. #4 legitimately
  carries two states (`延后 / 不做`) because two capabilities share the row.
  The merge immediately exposed a latent error: #2 (skill *discovery*) had been
  recorded as 已发布 in the old verdict table while its CAP record and backlog
  cell said 不做 — it was fixed to 不做 as part of the merge.
