# Scoped fork backlog

Fork-owned file. Upstream does not know this path, so a merge never touches it.
Companion to `docs/fork/UPSTREAM-MAPPING.md` (what the fork is allowed to change),
`docs/fork/F0-BASELINE.md` (the measured baseline) and
`docs/fork/WIRING-RATIONALE.md` (why capabilities are wired incrementally).

**This file is the single authority for status, scheduling and commit hashes**
(AGENTS.md §"Where work is tracked"). [`CAPABILITY-INDEX.md`](CAPABILITY-INDEX.md)
is a **router**, not a second source: it maps a capability name to its TASKS row
and its `capability/CAP-NN-*.md` record, and it does not restate verdicts. The
CAP records carry implementation detail (`file:line`, call chain, risks) and
**do not adjudicate status**. So: status questions → this file; implementation
questions → the CAP record; "which capability is which" → the index. When asked
"what's next", answer only from this tracker.

Status verified **2026-12-24** for `v0.13.0-scoped.5`
(fork line continues on the upstream `0.13.0` base; upstream `0.13.1` was absorbed
2026-12-20 with no fork version bump — see `docs/fork/UPSTREAM-0131-REVIEW.md`).
Current fork tag: `v0.13.0-scoped.5` (upstream base **0.13.0**, engine absorbed 2026-12-12
in PR #93 — the SQLite driver swap (#331) changes no public shape the
scoped layer uses; see `docs/fork/UPSTREAM-0130-REVIEW.md`; upstream `0.13.1`
absorbed 2026-12-20 — see `docs/fork/UPSTREAM-0131-REVIEW.md`; divergences baseline
re-pinned to `v0.13.1`). Tenant pool (#23) shipped in `.2` (PR #64,
calibration #65), procedural skills (#1/#2/#11, PR #73) in `.3`; the switch-honoring
fix (skillsEnabled/quickCheckOnOpen, PR #77) and flush-family knobs (#25, PR #79) ship
in `.4`; the six serverable-command port (#96) and the phantom-command-hint fix (#97)
ship in `0.13.0-scoped.1`; the host-named project axis (#7/#14, PR #101) ships in
`0.13.0-scoped.2`; the #2 skill-discovery migration-verdict correction ships in
`0.13.0-scoped.3`; the `/memory-consolidate` + `/memory-index-sessions` command ports (#12/#18, PR #105) ship in `0.13.0-scoped.4`; the policy-only overflow-episode sweep (#28, PR #108) ships in `0.13.0-scoped.5`. P0–P2 are complete
(P2 merged in PR #3, `f4407f7`);
all 5 adopted candidate rows are also complete.
The 22 candidate rows were assessed in order on 2026-11-22; rows #24/#25 joined the
table on 2026-12-06 (config-switch audit + its flush-family split-out). The 5 adopted rows
(#5, #6, #8, #21, #22) were implemented 2026-11-22/23. P3 is now explicitly
lower priority than all of them. Earlier updates to the host contract and
capability flag are recorded inline.
Current-state anchors in this file ("Current fork tag", "Official npm state",
"待 release" markers) are machine-reconciled against `package.json` /
`CHANGELOG.md` by `tests/fork/docs-sync.test.ts` — update them as part of the
release checklist (`docs/PUBLISHING.md`), not as separate archaeology.

## Done

| Item | Commit | Note |
| --- | --- | --- |
| Tenant-safe scoped entry (per-scope store, no env/globals) | `7c23d00` | |
| Cross-scope user profile + capability-aware policy | `0e18097` | |
| Publishable package + host-neutral provider descriptor | `ee3d8dd` | `@njuptlzf/pi-hermes-memory.scoped`, `hermes-scoped` |
| Publish under scoped name + credential guard | `32f3258`, `ce48f29` | `prepublishOnly` rejects credential-shaped files |
| Release smoke fix | `a505420` | tag `v0.11.0-scoped.1` |
| **`memory_search` wiring (per-scope FTS5 mirror)** | `cfa6254` | see below |
| LLM-injection contract + consolidation/review/flush + eval | `51aa48b`, `1cb50de`, `f8f67a2` | all P0 capabilities done |
| `0.11.0-scoped.3` release + repository.url fix | `232e71d` | published via `scripts/publish-scoped.mjs` |
| Manual publish script + CI publish deferred to P3 | `bca9830`, `9fca460` | `scripts/publish-scoped.mjs` |
| Fork line graduated to `main` + `0.11.0-scoped.4` release | — | published under `next` |
| `capabilities.sharedProfile: true` declaration (C6) + `0.11.0-scoped.5` release | `14374c1` | consumed by agent-chat capability contract |
| Host completion contract consumed end to end | agent-chat `v0.8.0` | agent-chat PR #6 merged/published 2026-11-20; `complete` now injected into scoped entry |
| **Correction detection (candidate #5)** | — | `src/scoped/correction.ts`: `isCorrection` + injected `complete` via `runMemoryOps`, failure-memory capture, no subprocess/project/UI; shares a `BackgroundGate` with review/flush |
| **Review tuning (#6 + #21 + #22)** | — | Read `MemoryConfig` instead of the `?? 6` literal; `turn_end` counts `toolResults`; `nudgeMode` + `minUserTurnsBeforeReview` additive in fork-owned types; `ProviderContext.tuning` passthrough. Design `docs/fork/P4-TUNING-DESIGN.md`, tests `tests/scoped/tuning.test.ts` |
| **P5 PR-A — D1 duplicate injection + R8 `reviewEnabled` port gap** | PR #21, `344f412` | `src/scoped/prompt-blocks.ts` strips our own policy/profile/standing tags before appending the fresh section, in both pi branches; `tuning.reviewEnabled` folds into config (Chain A). Tests `tests/scoped/prompt-blocks.test.ts` (7 cases). No pin code. |
| **Standing instructions (candidate #8, P5 PR-B)** | PR #22, `feb9596` | `layout.standingFile` absolute beside `USER.md` (profile dir, scope fallback); `StandingInstructions` built iff enabled, lazy-loaded once, rendered last in `promptSection()`; `tuning.standingInstructions` → config. Prompt only — no write surface. Design `docs/fork/P5-STANDING-DESIGN.md`, tests `tests/scoped/standing.test.ts` (8 cases) |
| **#4 residual D — recovery sidecar convergence** | PR #36, `b7d5dc5` | `ready` chain awaits `store.maintainRecoveryFiles()` (layered facade → scope + profile roots). Upstream `runRecoveryMaintenance` avoided — its `listMemoryStoreDirs` walks `projectsRoot` (forced). Design `docs/fork/P6-SESSION-MAINTENANCE-DESIGN.md`, tests `tests/scoped/session-maintenance.test.ts` cases 1-3 |
| **#4 residual A — bounded retention prune** | PR #36, `b7d5dc5` | `src/scoped/session-retention.ts` calls pure `pruneOldSessions` in `withCorruptionRecovery`, kicked off before backfill; default `sessionRetentionDays=0` = no-op. No cursor writes — backfill's own equality skip keeps pruned-but-listed sessions absent. Same design record, tests cases 4-6 |
| **#4 A host reachability — `policy.dataRetentionDays`** | done — released in `0.11.0-scoped.9` (`v0.11.0-scoped.9`, squash `a43fd37`) | Fork reads host `ctx.policy.dataRetentionDays` (policy-first, fallback `tuning.retentionDays`) and folds into `config.sessionRetentionDays` (Chain A); declares `capabilities.dataRetention: true`. Tests: session-maintenance 7/8 + provider.test descriptor. Host side landed: agent-chat `MemoryPolicy` protocol + manifest + warning (PR #22, `b1e7bcd`; baseline docs PR #18–#21). Release note: PR #42's fixture hardcoded the "recent" session date and time-bombed the next day in CI — fixed in PR #44 (`257c641`, fixture derives freshness from now); case 9 (PR #46, `703e417`) pins the retrieval face — the pruned session's verbatim text no longer matches `searchSessions`, proving "no longer retrievable" on the surface `session_search` reads. Post-release queue CLOSED: agent-chat dep-bump `0.11.0-scoped.6→.9` + conformance pin `=== true` (their PR #23, `cd1c607`), fake-product fixture declares `policy: {dataRetentionDays: 365}` + `memory-policy-wiring.test.ts` end-to-end wiring check (their PR #24). Layering settled there: the host verifies declaration→ctx crossing only — never provider internals (§0 counterfactual; behavior lives in cases 4-9 above). |
| **Procedural skills (candidates #1/#2/#11)** | PR #73, `48aa25a` — released in `0.12.0-scoped.3` | Core-level `SkillStore` consumes the formerly dead `layout.skillsDir`; upstream `registerSkillTool` reused directly (its tool file has no `AGENT_ROOT`); the forced edit is lazy `resolveAgentRoot()` in `src/store/skill-store.ts` (divergence applied); `hasSkills:true` only when mounted; `listSkills()` handle = rpc equivalent of the inert `/memory-skills`. Design `docs/fork/SKILLS-WIRING-DESIGN.md`, tests `tests/scoped/skills.test.ts` (4 cases). Host dep-bump deliberately deferred (host-side step 7, separate repo). |
| **Switch-honoring fix: `skillsEnabled` + `quickCheckOnOpen`** | PR #77 — released in `0.12.0-scoped.4` | The #73 slice killed the dead `hasSkills` declaration but left `config.skillsEnabled` itself unread — the scoped mount registered `skill_manage` unconditionally and hardcoded `hasSkills: true` (upstream gates three sites: `index.ts:308/344`, `prompt-context.ts:19`, `prompt-context.ts:19`). `config.quickCheckOnOpen` likewise never reached the core's `DatabaseManager` (upstream forwards at `index.ts:133`; the scoped core constructed it and never set it, so hosts could not skip the post-open integrity scan). Fix: one `skillsEnabled` variable in `entry.ts` gates both the mount and the flag (same shape as `sessionSearchEnabled`, prompt/mount can never diverge); `tenant-core.ts` forwards `setQuickCheckOnOpen(config.quickCheckOnOpen !== false)` before the first `getDb`. Tests: `skills.test.ts` cases 5–6 (case 5 fails pre-fix; default path stays on; `listSkills()` stays functional — parity with upstream, which builds the store unconditionally and gates only registration). |

Official npm state (verified 2026-12-24 against registry.npmjs.org):
`latest = 0.13.0-scoped.2`, `next = 0.13.0-scoped.5`.
`next` was advanced by `publish-scoped.mjs` (default tag) for the
`0.13.0-scoped.5` release; `latest` still points at `0.13.0-scoped.2`,
which was promoted by hand (`npm dist-tag add`) on 2026-12-17, so a plain
install still resolves to that fork build. Published prereleases may
be moved with `npm dist-tag add` even though `publish-scoped.mjs` refuses to
*publish* a prerelease directly under `latest`. Future releases keep using
`--tag next`, then promote `latest` explicitly if that build is to become the
default install.

**The package is fork-owned — "stable" can only mean a fork build.** Every
published version of `@njuptlzf/pi-hermes-memory.scoped` is on the `*-scoped.N` line,
starting at `0.11.0-scoped.1` (`ee3d8dd`, the fork's publishable-package commit).
The upstream source repository (`chandra447/pi-hermes-memory`) publishes a
*different package name*; nothing from upstream ever lands on this package's
`latest` or `next`. Both dist-tags therefore always select a fork build —
`0.11.0-scoped.1` is an older fork build, not "the upstream stable".
Moving `latest` back is a fork-version rollback, never a switch to upstream.
"Install the stable release" means "install the fork build we promoted"; the
`*-scoped.N` suffix marks the release line, not a perpetual beta.
agent-chat packages are at `v0.10.0` across `protocol`/`server` (separate repo;
verified 2026-11-30 against agent-chat main `dd28bec` — the maintenance-entry
consumer R-039 landed there in PRs #35/#36). Host current state is owned by the
host repo's own tracker; re-verify against it before quoting this line.
The local `npmmirror.com` mirror lags — do not use it to judge publish state;
pin `--registry=https://registry.npmjs.org --prefer-online` when verifying.

## Retrieval wiring (`cfa6254`) — what it did and did not do

Did: mount the **existing** `memory_search` tool in the scoped entry with one
SQLite FTS5 mirror per scope under `layout.memoryDir`; seed existing Markdown
on open; pass `dbManager` to `registerMemoryTool` so writes stay indexed;
mirror the shared profile into the calling scope; flip `hasSearch: true`.
No retrieval algorithm was written — the engine was already complete.

Did **not**: add vector / hybrid semantic retrieval. The repo has never had
`embedding` / `vector` / cosine code. `ROADMAP.md`'s "Hybrid Memory" means a
compact context + full injection + on-demand search policy, not vector search.
Revisit only if an eval set shows FTS5 recall is insufficient.

## P0 — complete (host side landed 2026-11-20)

| Item | Status | Depends on |
| --- | --- | --- |
| Host LLM-injection contract | **done & published** — agent-chat PR #6, `v0.8.0` (`createMemoryCompletion` in protocol + `session.ts`) | — |
| Auto-consolidation in scoped entry | done (`51aa48b`) | host `complete` callback |
| Background review in scoped entry | done (`1cb50de`) | same `complete` callback |
| Session flush in scoped entry | done (`1cb50de`) | same `complete` callback |
| Memory-quality eval set (24 cases) | done (`f8f67a2`) | — |

All four P0 capabilities are now wired end to end. `runMemoryOps` is the shared runner;
review/flush add no divergence to upstream handlers. Eval baseline 100%.
The host half was originally "pushed but unmerged" (`9ffca33`); it was rebased onto current
main, merged via agent-chat PR #6, and published as `v0.8.0` on 2026-11-20. A regression it
caused in agent-chat's failover suite (background completion stealing scripted model
responses) was fixed in the same PR by disabling memory on that test's product fixture.

The injection contract (`MemoryCompletion`: system+user → text, host owns
timeout/budget) landed in agent-chat's protocol + `session.ts` via
`createMemoryCompletion`, which adapts `modelRuntime.completeSimple` (same
model as the chat session, out-of-band from its history, no failover).
The scoped fork consumes it in `src/scoped/consolidation.ts`: bounded,
atomic-shrink, structured failure, no spawn/env/credentials. Review and flush
reuse the same `runMemoryOps` runner — no upstream handler was modified.

Why this needed a contract change: these three need an LLM call, but their
existing paths both fail inside a host — `pi.exec()` subprocess is forbidden by
`extension-admission.ts`, and `DirectReviewContext` (model/modelRegistry) is
never passed to the scoped entry. The host contract now exposes an optional
`complete` callback; a provider without it simply skips background work.

## P1 — contract

- ~~`capabilities.sharedProfile` not implemented~~ → **DONE 2026-11-20** (`14374c1`,
  `v0.11.0-scoped.5`): provider declares `sharedProfile: true`. The 2026-11-18 decision
  to wait for upstream sync was overtaken; the field was added fork-side without an
  SDK import (structured declaration only).
- ~~No runtime warning when a product depends on cross-scope profile but selects a
  provider that does not support it~~ → **DONE on the host 2026-11-20** (agent-chat C6,
  `v0.6.0`): `agent.memory.requiresSharedProfile` + `sharedProfileMismatchWarning()` in
  `createProductSession` emits an `onUINotify` warning; session still opens. Provider-side
  declaration is the other half of that contract (item above).
- `scoped-memory` C1–C7 hardening not done (external repo, ownership TBD) — **still open**,
  but moot for this fork: `scoped-memory` was **retired** from agent-chat in `v0.7.0`
  (2026-11-20) when `hermes-scoped` became the default. No product can select it anymore.

## P2 — engineering

- [x] Observability: `traceId` + `onMetric` on `provider.open()`, bounded metric
  window with success rate / P95 / cost / tool-failure counts, exposed via
  `session.metrics()`. Instrumentation lives in fork-owned
  `src/scoped/observability.ts`; upstream tool files stay untouched (`441444e`).
  As-implemented design: `docs/fork/P2-OBSERVABILITY-DESIGN.md`
- [x] Hardening: `completionLimits` in `src/scoped/completion-guard.ts` adds a
  defensive 15s timeout, one transient retry, and per-tenant serialisation with
  a 250ms minimum start interval. Host limits still win; the provider no longer
  trusts a host callback to bound itself (`441444e`)
- ~~Eval set~~: **done** (`f8f67a2`) — 24 cases, 90% overall / 100% adversarial
  pass line, runs in CI via `*.test.ts`.

## Backlog — upstream surface not wired into scoped (candidates, assessed)

Recorded 2026-11-21 by comparing the full Pi entry (`src/index.ts`) with the
scoped composition (`src/scoped/entry.ts` and `src/scoped/*`). Rows are still
**candidates, not current work and not a promise to implement**; the assessment
below records whether each one is worth doing, not a schedule. P3 sits after
this whole list. For the reasoning behind this staged, partial wiring — and why
it is deliberate rather than lost work — see `docs/fork/WIRING-RATIONALE.md`.

| # | Status | Candidate | Upstream surface | Scoped today / known constraint | Analyse before doing |
| --- | --- | --- | --- | --- | --- |
| 1 | 已发布 | Procedural skills (`skill_manage`) | `SkillStore`, `registerSkillTool`, CRUD, structured `SKILL.md` rendering | 接线前(2026-11-21): not mounted; `hasSkills:false`; `skillsEnabled` has no effect. 现状: `registerSkillTool` mounted when `skillsEnabled`, skills under `layout.skillsDir` (`entry.ts:660`) | per-tenant skill roots; whether procedures belong in a scope |
| 2 | 已实现 | Skill discovery / migration (**split**) | `resources_discover` (`index.ts:82-90`), `migrateLegacySkills` (`index.ts:303`), `ensureDiscoveredRoots` (`index.ts:304`, mkdir-only; 定义 `skill-store.ts:204-209`) | 接线前(2026-12-18): neither half wired. 现状: **discovery** registered at `entry.ts:675` — `pi.on("resources_discover")` returns `{ skillPaths: [layout.skillsDir] }`, gated by `skillsEnabled`, beside `registerSkillTool` (`:660`); upstream's `resolveProjectSkillDiscovery` is NOT reused (reads host-removed `projectsMemoryDir` + global skills dir). **migration**: 不做 — redundant (F3): all six `SkillStoreOptions` injected at `tenant-core.ts:147-154` (F2 passes), write path self-creates dirs (`skill-store.ts:440-441`, `:925-927`), read path returns `[]` when absent (`:831`), and scoped `create` writes `<slug>/SKILL.md` (`:440-454`) with root-level `.md` already scanned (`:805`, `:856`) — no legacy data to move. Tests `tests/scoped/skills.test.ts` cases 7–8 | **split, both faces settled** — discovery 已接 (additive, no host field needed): Pi fires the hook at `agent-session.js:1667` regardless of host code; skipping registration when `skillsEnabled:false` keeps the `hasHandlers` short-circuit (`agent-session.js:1670`). migration 不做 — redundant (F3). Split rationale: `CAP-43` §8. Host-side note (NOT a gate — AGENTS.md: "host doesn't call it yet is a to-do, not a blocker"): agent-chat's Pi session `noTools:"builtin"` has no `read` (`session.ts:1107`), so Pi does not render `<available_skills>` (`system-prompt.js:34,112`); that is the host's rendering slice, not a fork blocker |
| 3 | 已实现 | `session_search` tool | legacy SQLite FTS5 variant and `anchors` variant | current-session + host-port backfill DONE (scoped.6 + SESSION-BACKFILL); `hasSessionSearch:true` when history port/mount present | post-sync review 2026-11-29 (v0.12.0/#307): hyphenated-bareword raw queries (`alpha OR policy-only`) no longer die `no such column` — shared `normalizeFts5Query` benefits `session_search` AND `memory_search`; follow-up test CLOSED 2026-11-30 (PR #67, `3288776`): both retrieval faces pinned in `tests/scoped/search.test.ts` + `session-search.test.ts` §7 case 12 |
| 4 | 已实现 / 不做 | Session index pipeline | backfill, live index, shutdown indexing, prune/retention, ephemeral cleanup, recovery maintenance, `session_files` metadata | 接线前(2026-12-19): `session_files` 未接；`pruneEphemeralReviewSessions` 不做 — wiring it was a data-loss defect. 现状: **`session_files` 已接** — `src/scoped/session-search.ts` stamps a `session_files` row for every indexed session on both index paths (`indexScopedCurrentSession` for live turn_end/session_shutdown, and backfill): path `scoped-session://<sessionId>`, size 0, `mtime_ms` = host `updatedAt` (backfill) or index time (live). Retention now follows last activity, and every indexed session has the row so the upstream `NOT EXISTS(session_files)` branch is closed. **`pruneEphemeralReviewSessions` 仍 不做 — idle**: no scoped call site; the old data-loss predicate is pinned closed by the row — `tests/scoped/session-maintenance.test.ts` case 10 asserts removed 0 and session survives; case 11 asserts mtime = updatedAt, not header time | **已接** — `session_files` wired through the scoped writer (additive, no upstream file); ephemeral 不做 — idle. Tests `tests/scoped/session-maintenance.test.ts` cases 10–11 |
| 5 | 已实现 | Correction detection | `setupCorrectionDetector` two-pass pattern filter, immediate save | 接线前(2026-11-21): not wired; corrections only reach memory via periodic review. 现状: `src/scoped/correction.ts:65`, gated by `config.correctionDetection` | can reuse `runMemoryOps` + injected `complete`; needs trigger and routing |
| 6 | 已实现 | Tool-call-aware review nudge | tool-call threshold, `reviewEnabled`/`nudgeInterval`/`nudgeToolCalls`, UI notification | scoped review counts only user turns (default 6), no config knobs, no notify | host event shape; whether UI notification belongs to the provider |
| 7 | 已实现 | Project memory layer | host-injected project slug, `<tenant root>/projects/<slug>`, `target:"project"` | 接线前(2026-12-17): `projectStoreRef()` was `() => null` and `hasProjectStore:false`; `layout.projectsRoot` (`roots.ts:56-57,132`) had no creator or writer. 现状: the host injects one path segment via `ScopedHermesOptions.project` (`entry.ts:290`) — through the npm provider descriptor it arrives as `ctx.project` (`provider.ts:54`), is forwarded verbatim (`provider.ts:200`) and is advertised as `capabilities.projectAxis` (`provider.ts:135,178`); `openWithRoots` validates it and builds a `MemoryStore` at `<tenant root>/projects/<slug>` (`entry.ts:441`), and `memory_add{target:"project"}`, `/memory-insights`, `/memory-preview-context` and `promptSection()` (`entry.ts:561`) all receive that ref; without the option every behaviour is byte-identical to before | **已接** — additive port field, zero upstream files touched. `layout.projectsRoot` stays **inside** the tenant root and the scope key `{userId,productId,qual}` (`provider.ts:42`) is unchanged, so the axis can never become a shared dimension. Project *detection* stays with the host: upstream `detectProject`'s `os.homedir()` (`project.ts:101`) and `resolveProjectsRoot` (`paths.ts:59-62`) are never called, so no tenant path is guessed. Seed on open (`mkdirSync` at `entry.ts:447`) is forced by `MemoryStore.saveToDisk`'s temp dir living inside `memoryDir` (`memory-store.ts:997`); the project lock DB at `<projectsRoot>/.pi-hermes-locks.sqlite` (`markdown-mutation-lock.ts:14-15`) is closed on erase (`entry.ts:822`) and on the last view dispose (`entry.ts:837`). `skillStore.projectSkillsDir` stays null — it needs a project filesystem path, not a slug. Design: `PROJECT-MEMORY-DESIGN.md` |
| 8 | 已实现 | Standing instructions store + prompt block | `STANDING.md`, `<standing-instructions>` injected in every mode | 接线前(2026-11-21): no store, no prompt block. 现状: `layout.standingFile` rendered last in `promptSection()`, user-level beside `USER.md` | user-authored directives in a tenant: who owns and pins them |
| 9 | 已实现 | `/memory-pin` | command to pin/list/remove standing instructions | 现状: 命令已注册（`entry.ts` §9 → `registerStandingPinCommand`，upstream `standing-pin.ts:52`），写读同一 `layout.standingFile`；读面仍由 `promptSection()` 渲染 STANDING 块 | **用户写面已接** — 原样注册 upstream 命令，参数写租户 `standingFile`。**模型写面仍 `forbidden`** — `memory` 工具无 `standing` target（`memory-tool.ts:276`），fork 不得新增该通道（§Porting：adapter 不增能力） |
| 10 | 已实现 | `/memory-insights` | command showing stored memory inventory | 现状: 命令已注册（`registerInsightsCommand`，`insights.ts:64`），输出库存 + usage 信号；`memory_search` 仍上限 20 行（`memory-search-tool.ts`） | **已接（命令形式）** — 用户能看"存了什么"。**模型侧仍无枚举出口**：`memory_search` 上限 20 行、usage 统计无读取出口。那是另一条面，等真实诉求再按 §A 判，不得顺手并进本行 |
| 11 | 已发布 | `/memory-skills` | command listing procedural skills | 现状: 命令已注册（`registerSkillsCommand`，`skills-command.ts:1261`）+ 工具 `skill_manage`（`entry.ts:660`，`config.skillsEnabled` 门控）+ handle `listSkills()`（`entry.ts:809`） | **已接** — 三形态并存：命令（列目录）、工具（agent 自装载/写入）、handle（宿主/测试）。命令不依赖宿主先有命令面：注册后用户敲才触发，不敲即普通文本 |
| 12 | 已发布 | `/memory-consolidate` | manual consolidation trigger (upstream `registerConsolidateCommand`, one pass per store target) | 接线前(2026-12-22): 命令形式不注册（其 handler 走 `runDirectMemoryCompletion(ctx.model/…Registry)` + `execChildPrompt`，是绕过注入 `complete` 的第二条 LLM 路径）；能力经 `handle.compact()` 发布。现状: **命令已注册**（`src/scoped/maintenance-commands.ts:69`，挂载 `src/scoped/entry.ts:811`）— 命令形式照 upstream 注册，传输换成注入 `complete` 的同一 pass（`runCompaction` → `runScopedCompaction`，目标 memory/failure + 绑定的 project）；`handle.compact()` 仍是宿主面，两者共用同一互斥门 | The command form has a consumer; the old "no consumer" judgement was wrong on upstream's own evidence (AGENTS.md §"a registerCommand handler is not a forced constraint"). Real constraint: transport (`auto-consolidate.ts:321-450`). 命令端口 2026-12-22 落地，随 0.13.0-scoped.4 发布。Design: `MEMORY-COMPACT-DESIGN.md` §9 |
| 13 | 已实现 | `/memory-interview` | onboarding interview pre-filling the profile | 现状: 命令已注册（`registerInterviewCommand`，`interview.ts:13`），读写本租户 `USER.md` | **已接** — 纯 `store` + `ctx.ui.select`，无 env/子进程/模型；问答式 onboarding 走宿主桥接的对话即可 |
| 14 | 已实现 | `/memory-switch-project` (**split**) | list project memories only — upstream **never switches** (see the analyse cell) | 接线前(2026-12-17): not registered — the listing half was expressible over `ProjectStoreRef` (`project-context.ts:3`), the switching half does not exist upstream. 现状: registered from the scoped port (`src/scoped/switch-project-command.ts:37`, mounted at `entry.ts:697`) with `layout.projectsRoot` injected; the `process.cwd()` tail is replaced by the view's binding; the data面 comes from #7 | **split, both faces settled** — **List**: 已接 (TASKS #14); the two forced lines are `resolveProjectsRoot` (`paths.ts:59-62` → `layout.projectsRoot`) and the `process.cwd()` echo (`switch-project.ts:70` → binding). **Switch**: 不做 — it does not exist upstream: `registerSwitchProjectCommand(pi, config?)` receives no project ref (`switch-project.ts:16`) and the 75-line handler only lists dirs, counts entries and notifies, so a real switch would **add** a capability upstream lacks (AGENTS.md rule 2). The actual project write path is `memory_add{target:"project"}` (`memory-tool.ts:366-372,481`), which rides #7 |
| 15 | 已实现 | `/learn-memory-tool` | command teaching the memory tools | 现状: 命令已注册（`registerLearnMemoryCommand`，`learn-memory.ts:25`），纯静态指引，无存储依赖。原缺口(2026-12-16): 教程文案是上游"整机安装"版，租户里教了 4 个未注册命令、`~/.pi/agent/memory/` 假路径和 `memoryMode="legacy-inject"` 假模式；现状: 上游原文仍是默认（`src/index.ts` 不变），租户经可选 `lineOverrides`（`SCOPED_LEARN_OVERRIDES`，`entry.ts:141`）只替换失真行 | **已接** — 无任何外部依赖；`ctx.ui.select` 分节展示，上游分节文案由 `applyLineOverrides()`（`learn-memory.ts:215`）在 `ctx.ui.notify` 前过滤，空表即逐字上游。租户侧 `tests/scoped/phantom-hints.test.ts` 断言输出不含那 4 个命令名/假路径/legacy 模式，并断言每条 override 仍匹配到真实上游行（改动上游文案会让 override 失效并立即失败）；默认文案逐字锁定在 `tests/handlers/learn-memory.test.ts` |
| 16 | 不做 | `/memory-sync-markdown` | repair command syncing Markdown into SQLite | 现状: not registered; scoped seeds the mirror on every open. Handler scans `path.resolve(agentRoot, "projects-memory")` and `readdirSync(agentRoot)` (`sync-markdown-memories.ts:52-72`) | **not-applicable** — the scan targets `AGENT_ROOT` legacy layouts that do not exist under tenant roots, and walking them from a tenant crosses the isolation boundary. The underlying need (re-index after an external Markdown edit) is answered by the open-time seed. **Separate defect — fixed 2026-12-16 (all occurrences now closed)**: `memory-tool.ts` used to tell scoped users to run this unregistered command in three user-facing strings. `registerMemoryTool()` now takes an optional trailing `syncHints`; `DEFAULT_SYNC_HINTS` reproduces the upstream text verbatim (so the Pi entry in `src/index.ts` is unchanged) and `src/scoped/entry.ts` injects tenant wording. Pinned by 4 cases in `tests/tools/memory-tool.test.ts`; registered in `divergences.json`. **The last occurrence — `src/store/memory-store.ts:976` (exhausted lock-retry error) — was fixed 2026-12-16**: its actionable tail moved into `DEFAULT_REPAIR_HINT` (`memory-store.ts:48`) and became overridable via `setRepairHint()` (`memory-store.ts:104`); `src/scoped/tenant-core.ts:127` injects tenant wording, while the two invariant sentences before the tail stay hardcoded. Default text is byte-identical to upstream, so `tests/store/memory-store.test.ts:2435` still passes; the override is pinned by a second store case plus a mounted-tenant end-to-end case in `tests/scoped/phantom-hints.test.ts`; registered in `divergences.json` |
| 17 | 已实现 | `/memory-preview-context` | command previewing the exact injected context | 现状: 命令已注册（`registerPreviewContextCommand`，`preview-context.ts:25`），用 store + 注入 config + standing 块 | **已接** — 消费者是**用户**（要看注入了什么）；`promptSection()` 的消费者是宿主。两者不同，故不构成 redundant |
| 18 | 已发布 | `/memory-index-sessions` | manual session indexing command (upstream's unbounded `indexAllSessions`, distinct from the bounded auto-backfill) | 接线前(2026-12-22): 命令形式不注册（`/memory-index-sessions` 属命令族）；能力经 `handle.reindexSessions()` 发布；`startScopedHistoryBackfill` 覆盖 **auto/incremental** 路径（cursor=`updatedAt`，50/open 上限），手动全量重建走 handle。现状: **命令已注册**（`src/scoped/maintenance-commands.ts:156`，挂载 `src/scoped/entry.ts:812-815`），deps 与 `handle.reindexSessions()` 同源（`runSessionReindex` → `reindexScopedHistory`，`mode:"full"`、priority gate claim、retention 截止按调用时计算）；无 history 端口或关闭 session_search 时给出 `SCOPED_REINDEX_NO_HISTORY_PORT` / `SCOPED_REINDEX_NO_SESSION_SEARCH` notice 而非抛错 | The command form has a consumer; the old "no consumer" judgement was wrong (AGENTS.md §"a registerCommand handler is not a forced constraint"). Forced constraint: upstream scans `SESSIONS_DIR`/`AGENT_ROOT` and opens its own DB (`index-sessions.ts:35,45,46`). #3/#4 (session source) already landed — the old "nothing to index" blocker is void. 命令端口 2026-12-22 落地，随 0.13.0-scoped.4 发布。Design: `SESSION-REINDEX-DESIGN.md` §8 |
| 19 | 不做 | Prompt modes | `memoryMode:"legacy-inject"`, policy styles `full/compact/custom/none`, full `<memory-context>` block | scoped always uses `buildScopedMemoryPolicy()` + shared profile + retrieval block | **redundant** — `buildScopedMemoryPolicy()` (`policy.ts:32`) exists precisely because a host-owned prompt must be assembled from flags, not from upstream's `legacy-inject` template; the legacy block and the style switch have no consumer in a tenant that never injects a full `<memory-context>` block. Policy styles are host-side prompting, not a provider capability |
| 20 | 不做 | Startup migration / repair | extension-root migration, legacy project-dir migration, skill migration, Markdown→SQLite sync | no migration commands; only per-open mirror reconciliation | **not-applicable** — startup migration/repair targets `AGENT_ROOT` legacy paths that tenant roots do not have; scoped roots are host-computed and validated at construction (`roots.ts`). Nothing to migrate into |
| 21 | 已实现 | Provider option passthrough | `injectPrompt`, `autoRetrieve`, `retrievalBudget`, `profilePromptChars`, review turn/message budgets | supported by `openScopedHermesMemory()` but absent from `ProviderContext`/`provider.open()` | host-neutral way to expose tuning without leaking upstream config |
| 22 | 已实现 | Review/flush config surface | `reviewEnabled`, `nudgeInterval`, `reviewRecentMessages`, UI notifications | scoped review/flush use fixed defaults behind `complete` | same as row 6, plus whether hosts need to tune it |
| 23 | 已发布 | Tenant pool: shared core + view handles (no upstream counterpart — fork lifecycle fix) | none (all touched files are fork-owned) | `claimedRoots` one-handle-per-root rejects the host's per-run open; dual connections lose cursor blobs (repro `scripts/experiments/repro-dual-handle.ts`) | **Design: `docs/fork/TENANT-POOL-DESIGN.md`** (v1, design-only) |
| 24 | 已实现 | Config-switch honoring audit (axis the 23-row feature backlog never tracked): every `MemoryConfig` field a host can fold via `options.config` must actually be read at the scoped mount/construction site | audit 2026-12-06: 43 fields; read via fold (`tenant-core.ts`) or store (`memory-store.ts:160-175/611-613` — memoryMode family, failureInjection family, overflow family all honored through the store's own config reads); unread found: `skillsEnabled`, `quickCheckOnOpen` (both fixed, see Done row), and the flush family | flush family re-verdict → split out as row #25 with design `P7-FLUSH-KNOBS-DESIGN.md`. `flushOnCompact`+`flushCompactTimeoutMs` stay legitimately unwired: the host never emits `session_before_compact` (agent-chat server: zero emitters) — the inert-event class; re-open only if the provider `compact()` port gains a flush hook | per-field: restate in host-expected behavioral language (WIRING-CONTRACT gate 1) before wiring any further audit find |
| 25 | 已实现 | Flush-knob wiring (`flushOnShutdown` / `flushMinTurns` / `flushRecentMessages`) — re-adjudication of P4 §4.4's superseded non-goal | **DONE — released in `0.12.0-scoped.4` (PR #79)**. Was: all three reach the tenant through `foldConfig` and were unread; worse, scoped gated the shutdown flush on `reviewEnabled` (`review-flush.ts:183`), which upstream never does (`background-review.ts:201` consumes it; flush is gated by `flushOnShutdown`, `session-flush.ts:285`) — disabling review silently killed the last-chance save. `flushMinTurns` (upstream default 6) sat frozen at an implicit ~1 (`turnsSinceReview === 0`), and flush shared review's `reviewRecentMessages` budget where upstream keeps two | **Design: `docs/fork/P7-FLUSH-KNOBS-DESIGN.md`** §2/§6 (three one-line gate/budget sites in `review-flush.ts`, zero upstream files; R1 = short sessions stop flushing by upstream default — aligned and documented) |
| 26 | 已实现 | Custom message types as user input (upstream #326) | `src/user-message.ts` (`projectUserMessage` / `userMessageFromEntry`); `MemoryConfig.userMessageCustomTypes` (`types.ts:151`) | 接线前(2026-12-19): 延后 — engine merged (PR #83) but no fork call site passed the type list (`review-flush.ts:97` / `correction.ts:101` called `collectMessageParts` with 2 args, `session-search.ts` shims called `parseSessionManagerSnapshot` with 1, `tenant-core.ts:146` built `DatabaseManager` with 1). 现状: **已接** — all four sites pass `config.userMessageCustomTypes`: `review-flush.ts` conversationParts/collectMessageParts (3 args) plus the message_end counter via `projectUserMessage`; `correction.ts` message_end gate + collectMessageParts; `session-search.ts` `indexCurrentSession` -> parseSessionManagerSnapshot(session, dbManager.userMessageCustomTypes); `tenant-core.ts:156` `new DatabaseManager(layout.memoryDir, { userMessageCustomTypes: config.userMessageCustomTypes })`. New `tests/scoped/user-message-types.test.ts` (4 cases) | **已接** — policy-shaped, zero upstream files; `userMessageCustomTypes` is an upstream `MemoryConfig` field folded from `options.config`. |
| 27 | 不做 | `projectSkillsLocation: "home" / "repo"` (**split**) | `MemoryConfig.projectSkillsLocation` (`types.ts:28,160`), validator `config.ts:29,73-74,121`; `SkillStore.setProjectContext` (`skill-store.ts`) + `resolveProjectSkillDiscovery` / `registerProjectSkillDiscoveryHandler` (`index.ts:106-127,391`) gained optional `location` / `trusted` | 接线前(2026-12-20): new upstream field, no scoped caller. 现状: **home** (default) already effective — skills live under `layout.skillsDir` inside the tenant root; scoped builds `SkillStore` with `projectSkillsDir: null` / `projectName: null` (`tenant-core.ts:147-154`), never calls `setProjectContext`, and discovery returns `[layout.skillsDir]` (`entry.ts:677-679`). **repo** 不做 — not-applicable: it needs `<worktreeTop>/.agents/skills` plus Pi's `isProjectTrusted(ctx)` (`index.ts:106-127,391`); a tenant root has neither — the project axis is a host-injected slug (`entry.ts:290`, `provider.ts`), not a git worktree path with a trust flag (TASKS #7/#14). | **split, both faces settled** — home 已生效 (default; no code change, additive-with-constraint, zero upstream files); repo **不做 — not-applicable** (no worktree path / Pi project-trust signal inside a tenant). Re-open only if a host injects a per-tenant worktree root AND a trust signal. Evidence `docs/fork/UPSTREAM-0131-REVIEW.md` §Q3; detail `capability/CAP-46-project-skills-location.md`. |
| 28 | 已发布 | Policy-only overflow-episode lifecycle sweep (`runOverflowSweep`, upstream #284) for scope + bound project store | `MemoryStore.runOverflowSweep` (`memory-store.ts:336`, `overflowSweepEnabled` `:229-233`); global store sweep fired once per upstream extension instance inside `createMemoryInitializer` (`src/index.ts:339-347`, `initialized` flag `src/memory-initialization.ts:41-47`); project store sweep on newly bound project in `bindProjectFromCwd` (`src/index.ts:257-265`); project consolidator binding (`src/index.ts:469-475`) | 接线前(2026-12-24): scope store 从未调用 `runOverflowSweep()`，`session_start` 只 `await ready`；`projectStore` 无 consolidator 且漏传 `projectCharLimit`（属 idle，引擎本身可在进程内跑）。现状: **已接** — fork-owned `src/scoped/overflow-sweep.ts` `createOverflowEpisodeSweep`（`entry.ts:611-617` 构建，`entry.ts:683-688` `pi.on("session_start")` 在 `await ready` 后 fire-and-forget 触发，对齐 upstream `src/index.ts:340-342`）；scope 直接扫 `core.scopeStore`（layered facade 未路由 `runOverflowSweep`，直调避免 `LAYERED_STORE_UNROUTED`），project 在同一 `backgroundGate` 租约内先 `projectStore.loadFromDisk()` 再 `projectStore.runOverflowSweep()`（`core.ready` 只载 scope+profile）；`projectStore.setConsolidator` 按 view 绑定于 `entry.ts:891-898`（`toolTarget: target === "memory" ? "project" : target`），`projectStore` 构造显式传 `memoryCharLimit: config.projectCharLimit`（`entry.ts:456`）。Tests: `tests/scoped/overflow-sweep.test.ts` T1–T7 | **已接** — policy-shaped，零 upstream 文件改动（`divergences.json` 不新增 upstream 条目），复用 upstream `MemoryStore.runOverflowSweep` 原语义（grace/cooldown、失败也关片段防重试风暴均为 upstream 原设计）。默认值变化决策（`projectCharLimit` 生效于 project store）：**align and document**（对齐 upstream `src/index.ts:225`，消除配置字段被忽略的 drift；`tests/scoped/compaction.test.ts` fixture 显式补 `projectCharLimit: 120`）。门控条件不变：`ctx.complete` 注入 + `memoryOverflowStrategy: "auto-consolidate"`（默认）+ `memoryMode: "policy-only"`（默认）；无 `complete` 时 runner 为 `null` 且不绑 consolidator。共享 `backgroundGate` 串行化 review/flush/correction/`compact()`，`isDisposed()` 循环条件保证 `erase()` drain 后不再抢占 gate。Re-open condition: host 不再发射 `session_start`（当前消费点 `entry.ts:683`），或租户池/`core.scopeStore` 共享契约改变。Design: `docs/fork/OVERFLOW-SWEEP-DESIGN.md`；detail: `capability/CAP-47-overflow-episode-sweep.md`。PR #108（squash `3956ba7`），2026-12-24 落地，随 0.13.0-scoped.5 发布。 |

Not in this backlog because already wired through the shared engine or scoped
adapter: persistent memory/failure writes, `memory_search` with a per-scope
FTS5 mirror, per-turn automatic retrieval, auto-consolidation (cap-enforced inline
and policy-only lifecycle sweep #28) when `complete` is injected, background
review / session flush when `complete` is injected, secret scanning, memory
aging, extended store, metrics, `erase()` and `dispose()`.

Housekeeping found during the comparison — **DONE**: the header comment in
`src/scoped/entry.ts` was corrected; it now documents that background review and
session flush are wired through `src/scoped/review-flush.ts` (and correction
detection through `src/scoped/correction.ts`), all sharing one background gate.

### Status legend (assessment 2026-11-22, updated 2026-12-09)

The **Status** column above is the single state for each row. `已发布` / `已实现`
mean shipped; `延后` means an external prerequisite is missing (a re-open condition
is in the row); `不做` means the current host/fork design deliberately excludes it.
The Summary sentence below is machine-checked against this column in both
directions (docs-sync rule ⑤).

The **Scoped today / known constraint** column records what the fork looked like at
assessment time. When a row ships, that cell is updated to `接线前(date): … 现状: …`
so the original gap stays readable as history — a shipped row carrying unmarked
"not mounted"-style wording fails docs-sync rule ⑨.


Summary (as of the 2026-11-22 assessment — kept as the original tally; later
flips are recorded in the rows themselves and in the notes below):
**5 采纳**（#5, #6, #8, #21, #22）, **7 延后**（#1, #2, #3, #4, #11, #12, #18）,
**10 不做**（#7, #9, #13, #14, #15, #16, #17, #19, #20；#10 于 2026-12-14 翻为 可接，见该行）、**2 可接**（#2, #10）. If work starts, take
adopted rows in numeric order; #21/#22 travel with #6.
**Done so far: #5, #6, #8, #21, #22 — all 5 adopted rows complete**
(2026-11-22 / 2026-11-23). #3 is now fully answered by the host history port (agent-chat PR #17,
`dcb07c3`) plus the scoped backfill slice (`SESSION-BACKFILL-DESIGN.md`):
`session_search` recalls previously saved sessions of this scope, not just the
live one. #4 residuals D (recovery sidecar convergence) and A (bounded retention
prune) are implemented 2026-11-26 per `P6-SESSION-MAINTENANCE-DESIGN.md` —
both fork-owned, default behavior unchanged. `session_files` materialisation stays
unwired — the disk-scan entry's size/mtime cache is answered by the backfill
`updatedAt` cursor (same job, different carrier), and retention holds via upstream's
own `session_files IS NULL → started_at` prune fallback. Orphan review-session
cleanup flipped 2026-11-30 to 不做: a seam test proved the upstream predicate
(`NOT EXISTS(session_files)` + content LIKE wrapper at start) matches an ordinary
host-supplied user message on the tenant mirror, so wiring it would delete real
conversations — a data-loss defect, not a noop (row #4's cell carries the locators).
The remaining 延后 rows are none — the last two (#4's `session_files` and #26) were wired on 2026-12-19. #7 (project memory layer) and #14 (list command) left the 延后 set on 2026-12-17 — the host injects the slug and the scoped port owns both faces, per `PROJECT-MEMORY-DESIGN.md`. #25 (flush knobs) left the 延后
set on 2026-12-07 — implemented per `P7-FLUSH-KNOBS-DESIGN.md` §2, awaiting release; that design's §6 records the
as-built sites and the 11/11 test evidence.
#1/#2/#11 shipped in `0.12.0-scoped.3` (PR #73), #16 moved to 不做 on the provider-swap gate, and #24 (the config-switch audit that produced both) is DONE — its two dead-key findings fixed in PR #77. #12 and #18 left the 延后 set when they shipped in
`0.11.0-scoped.10`. #8 landed
in two PRs per the design's §9 split:
**PR #21** fixed D1 (the section was injected twice on the agent-chat path) and
folded in R8's `reviewEnabled` port gap — same defect class, a policy switch a
provider-loaded host could not reach; **PR #22** wired user-level standing
instructions. The enable switch lives in `ScopedMemoryTuning` because upstream's
`standingInstructionsEnabled` is config-file-bound and unreachable from a
multi-tenant host; pins are **`user`-level**, beside `USER.md`, following that
person across their scopes. The first draft had said scope-level; the review
question "what does a rule pinned *for this course* even mean?" exposed that
argument as circular, and upstream's own placement (`STANDING.md` next to
`USER.md` in `globalDir`) settled it. Deferred and rejected rows are unchanged.

## Upstream sync review — 2026-12-09 (#326, not a release)

`upstream/main` advanced `1588d9e` → `8fc3f1e` with one commit,
`feat: project selected Pi custom messages as user input (#326)`, **no new
upstream tag**. Full four-question review: `docs/fork/UPSTREAM-326-REVIEW.md`.

- **Wired capabilities affected**: none broken. `collectMessageParts`,
  `parseSessionManagerSnapshot`, `indexCurrentSession` all gained **optional**
  parameters; the fork's 2-arg / 1-arg / 1-arg call sites keep their behavior.
  `pruneOldSessions` is unchanged, so CAP-29's deferred verdict stands.
- **Free gains**: schema auto-migration adds `projection` / `custom_type`
  columns; `indexSessionOnce` index accounting fixed. Neither needs fork code.
- **New candidate**: host-designated custom message types as user input —
  **backlog row #26**, status 延后, blocked by the real-consumer gate. That row
  is the only place its verdict and re-open condition are written; the
  implementation detail lives in `capability/CAP-45-custom-message-types.md`.
- **No version bump**: upstream cut no tag, so the fork line stays
  `0.12.0-scoped.4`. The divergence baseline **was** re-pinned to `8fc3f1e` by
  the drill (recorded as `v0.12.0+#326 (untagged 8fc3f1e)`); the gate went
  147/13/0/5 → 144/0/0/0. A later `v0.12.1` release triggers the normal drill.

## Upstream sync review — 2026-12-20 (v0.13.1, not a release)

`upstream/main` advanced `v0.13.0` (`dd852f8`) → `v0.13.1` (`18a863a`): 5 commits
(4 substantive), 28 files, +2625/−99. Trigger: the fork-delta gate went red on an
unrelated PR because it compares to `upstream/main`, not the last merged tag.
Full four-question review: `docs/fork/UPSTREAM-0131-REVIEW.md`.

- **Wired capabilities affected**: none broken. Every changed export gained a
  trailing optional parameter (`resolveProjectSkillDiscovery`,
  `registerProjectSkillDiscoveryHandler`, `SkillStore.setProjectContext`) and the
  scoped layer calls none of them; `npm run check` clean on the merged tree.
- **Free gains**: short-CJK literal fallback (#291/#295) rides the unchanged
  `searchMemories` (`retrieval.ts:96`) into CAP-02/03; `/memory-pin` parsing +
  `#`-pin validation and frontmatter-preserving skill edits land on wired rows
  #9/#11. Overflow episode sidecar (#284) is now written for scoped stores but
  has no scoped sweep caller — noted, not wired.
- **New candidate**: `projectSkillsLocation: "home" / "repo"` — split — home
  (default) already effective, repo **不做 — not-applicable** (no worktree path /
  Pi project-trust signal inside a tenant). Backlog row **#27**; detail
  `capability/CAP-46-project-skills-location.md`.
- **No version bump**: upstream cut a tag but no behavior change reaches a host,
  so the fork stays `0.13.0-scoped.3`. The divergence baseline was re-pinned to
  `v0.13.1` / `18a863a`; the gate returned to 165/0/0/0 (163 + the review and
  CAP-46 records). Full suite 88/88, docs-sync 16/16.

## P3 — CI auto-publish (deferred; lowest priority, after the 22 candidates)

**Decision: deprioritized.** Releases are cut by hand with
`node scripts/publish-scoped.mjs` (uses the machine's already-authenticated npm;
never reads or logs the token). CI OIDC publishing is blocked and not worth
the setup cost right now. This section is intentionally placed after the
candidate backlog and its assessment: P3 is lower priority than all 22 rows.

To re-enable, in order:
1. Configure a **security key** on the npm account (njuptlzf). npm deprecated
   TOTP (`TotpDeprecated:true`); only a physical/passkey factor is accepted.
   npm requires 2FA at account level before it will let us edit package
   settings ("Please configure 2FA to edit this package").
2. On npmjs.com → `@njuptlzf/pi-hermes-memory.scoped` → Settings → Trusted publishing,
   add a GitHub Actions publisher: user `njuptlzf`, repo `pi-hermes-memory.scoped`,
   workflow `publish.yml`, environment `publish`, and **check "Allow npm
   publish"** (new configs default to stage-only). The `repository.url` drift
   that caused the earlier E404 is already fixed in `package.json`.
3. Dispatch `publish.yml` with `ref: v<version>`, `dist-tag: next` and verify
   the OIDC publish lands (all earlier "successful" runs had skipped publish
   because the version was already on npm).

## Test reliability (Windows)

Fixed: `background-review.test.ts`'s `reviewInProgress` subtest used a fixed
`settle(5)` plus a never-resolving exec; the real `execChildPrompt`'s temp-file
I/O outlasted the wait on Windows, so the assertion failed and leaked a pending
review into the next test. Reworked to a deterministic started/gate signal.
Also fixed three other Windows-only failures that broke `npm test` on this
machine: `pi-child-process.test.ts` assumed `pi` as the child command
(Windows resolves `node.exe` + CLI path) and asserted POSIX `0o600` mode bits;
`skills-command.test.ts` compared a raw POSIX path against a `path.resolve`d
one; and `package.json`'s test script invoked `tests/run-all.sh` directly
(cmd.exe cannot run a bash script) — now `bash tests/run-all.sh`.
`project-rebinding.test.ts` hung in cleanup because it registered the extension
(opening `sessions.db` + WAL and lock SQLite handles under the temp agent root)
but never fired `session_shutdown`, so Windows could not unlink the open files
and `rmTestDir` retried until the runner timed out. The test now emits the full
shutdown handler chain before teardown; 3/3 fast passes.
`session-indexer.test.ts` also failed on Windows because the `excludeDirs` case
created a literal `nope-*` directory (`*` is illegal in Windows paths). It now
creates `nope-artifacts` and still matches the same `nope-*` glob, so the test
keeps its meaning on both platforms.
`sqlite-lazy-load.test.ts` failed for the same class of reason: its spawned ESM
probe imported bare `D:\...` paths, which Node rejects with
`ERR_UNSUPPORTED_ESM_URL_SCHEME`. It now uses `pathToFileURL().href`.
`sqlite-native.test.ts` compared a `path.join`-derived package root against a
hard-coded POSIX path; the expectation now uses `path.join` too, so separators
no longer matter.

Still slow on this Windows box (pre-existing on clean HEAD, unrelated to fork
code): `extension-root-migration.test.ts` and a few store tests exceed the
default 120s per-file timeout. Use `TEST_TIMEOUT=400 npm test`, or run on Linux
CI. `prompt-injection.test.ts` had the same open-handle issue (registerWith()
re-registers the extension 5× without shutdown); it now collects every shutdown
handler and fires them before `rmTestDir`, so no temp dirs leak.
`tests/run-all.sh` went through `npx` for every file (~50 npm startups); under
long-suite pressure npm intermittently died with "Could not determine Node.js
install directory" and nested spawns stalled. It now prefers the checkout's
local `node_modules/.bin/tsx` and falls back to `npx tsx` only without a local
install. These make the default-timeout full suite deterministic.

## Release mechanics (fork line)

- `release.yml` **always checks out `main`**, whose `package.json` used to be
  `0.11.0` (the pre-fork version, before the fork introduced scoped packaging).
  Running it would publish the wrong package. Do not use it for the fork line.
- **All versions on npm are fork builds.** `@njuptlzf/pi-hermes-memory.scoped` is the
  fork's own package (created at `ee3d8dd`); upstream's source repo publishes
  under a different name. The `*-scoped.N` suffix is this fork's release line,
  not a signal that a non-fork "stable" exists. Promoting a build to `latest`
  makes it the default `npm install`; rolling back picks an older fork build.
- **Manual path (current)**: bump version + `PROVIDER_VERSION` together, add the
  CHANGELOG section, commit/tag, then run `node scripts/publish-scoped.mjs`.
  It uses the machine's `~/.npmrc` token for the official registry (reads only
  its presence, never the value), guards version drift / dirty tree / duplicate
  version / credentials, and polls registry propagation. `--dry-run` for preflight.
- Correct CI path (blocked, see P3): dispatch `publish.yml` with `ref: v<version>`
  and a non-`latest` dist-tag (prereleases are rejected on `latest`).
