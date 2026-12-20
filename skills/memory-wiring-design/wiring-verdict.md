# Wiring verdict framework — details

Companion to `SKILL.md`. Read when judging question 2 (semantic worth) or
re-checking a stale backlog verdict.

## Two different tables — do not conflate them

There are two classification jobs and they answer different questions. Mixing
them produces verdicts that look rigorous and are not (that is how "inert rpc
command" became a blanket excuse across eight CAP records).

| Table | Answers | Used when |
|---|---|---|
| **§A Verdict reasons** | *Should this candidate be wired? If not, what kind of "no" is it?* | Judging a backlog row / a newly surfaced candidate |
| **§B Difference classes** | *When scoped code mirrors upstream, what kind of difference is this line?* | Rewriting an upstream handler inside `src/scoped/` |

## §A Verdict reasons (the backlog test)

**A verdict is not a label you pick — it is the residue of three facts you read
first.** Picking a class first and justifying it afterwards is how #9 became
"policy-shaped" (a negotiable division of labour) when the real fact was
"upstream never exposed this channel to the agent at all". Always establish the
three facts in order; the class then falls out.

### Step 0 — the three facts (read the code, do not recall)

| # | Fact to establish | Where to look | Why it decides the class |
|---|---|---|---|
| **F1** | What does the upstream code actually do, and through **which channel**? | the handler / tool registration | A channel is scoped to a **subject**: some are user-only (`registerCommand`), some model-only (`registerTool`), some both |
| **F2** | Can that channel run **inside a tenant**? | does it read `process.env`/`os.homedir()`, spawn a process, need a `model` the host never passes, scan `AGENT_ROOT`? | If it can run, the upstream path is used — a rewrite is a **defect** (AGENTS.md §Porting) |
| **F3** | Does a **real gap** remain once the channel is available? | is there already an export returning the same information? | "Real" means information the consumer cannot otherwise obtain — not "a different rendering" |

**One rule dominates all three**: the fork is an **adapter, not a product**. It
may make upstream run inside a tenant; it may **not** add a capability, a
channel, or a subject that upstream does not have. §Porting states it as *"a
needless rewrite is a fork defect, not a feature"* — the same logic forbids
inventing new surfaces. Every `forbidden` below traces to this, never to a
taste-based safety opinion.

### Step 1 — the classes (each is a fact pattern, not a preference)

| Class | Fact pattern | Treatment | Re-open when |
|---|---|---|---|
| **not-applicable** | **F2 fails on the premise**: the thing it operates on does not exist in a tenant — `AGENT_ROOT` legacy layout, a shared dimension the tenant root replaces — or it needs import-time `process.env`/`os.homedir()`/a spawned process, with no injectable substitute. | 不做. Name the missing premise **and** whether a host injection could supply it. | A host injects the missing input (then re-judge — it becomes `blocked-by`). |
| **forbidden** | **F1 shows the channel is subject-scoped and the proposal widens it**: upstream exposes the write surface only to the user (`registerCommand`) and the tool enum has no such target, so the fork must not hand it to the agent. | 不做. Cite the upstream line that scopes the channel. **Never cite "governance" without that line.** | Only if upstream itself widens the channel. |
| **blocked-by N** | Expressible (**F2 passes**), but depends on a row that is not done yet (`#N`). | 不做 **for now**, labelled by the blocking row. This is a **queue position, not a refusal**. | The blocking row lands; then re-judge, it usually becomes `additive`. |
| **redundant** | Expressible, and **F3 fails**: the same information is already obtainable — same string, same data, only a different presentation. | 不做. Name the export that already returns it. | That export is removed or narrowed. |
| **idle** | Expressible, a genuine gap, but **no caller today** — the host has not built the entry point, or the product surface does not exist yet. | **待办, not 不做.** Recorded as work waiting for a caller. | A caller appears. "The host does not call it yet" is a to-do, never a blocker (AGENTS.md). |
| **additive** | Expressible, real gap, no existing export, a caller plausibly reaches it. | **接线.** Name the wiring site (`file:line`). | — |

**Only the first two mean "cannot or must not".** `blocked-by`, `redundant` and
`idle` all describe capabilities the fork *could* have — they differ in *why it
is not now*: waiting on a dependency, no information gain, or no caller. Writing
any of them as "不做" hides a to-do as a closed decision. That is exactly what
happened to #14 (a queue behind #7, written as a permanent refusal) and #13/#15
(a missing host entry point, written as "no consumer, case closed").

**A command form is never a class by itself.** Whether a `registerCommand`
handler has a caller is the `idle` test applied to that sub-surface. It is never
`not-applicable`: registration is accepted in every mode (`loader.js:191`),
`getCommand` does not filter by mode (`runner.js:361-398`), and `prompt()`
dispatches a leading `/` to it (`agent-session.js:715`).

**Sub-surfaces are judged separately, always.** #9 is the canonical case: the
read surface is wired, the **user** write surface is `idle` (no host command
entry yet), and the **model** write surface is `forbidden` (upstream never
exposed it). One row, three verdicts. Merging them into one "不做" is what made
the entry look like a deliberate design decision instead of an unbuilt UI.

### Step 2 — record format

Every non-wired row carries: **class** + **the fact that decided it** (`file:line`)
+ **re-open condition**. When a row has several sub-surfaces, list them
separately inside the same row.

## §B Difference classes (the in-scoped rewrite test)

When scoped code mirrors an upstream handler, classify **every** difference:

| Class | Test | Treatment |
|---|---|---|
| **Forced** | Upstream path structurally unusable in-process: import-time `process.env`/`os.homedir()`, subprocess spawn, an `AGENT_ROOT`-derived path, or `model`/`modelRegistry` the host never passes | Rewrite in fork-owned files; record the constraint in the file header and design record |
| **Unforced drift** | Literal default copied by hand, config field left unread, threshold hardcoded | **Defect** — delete it and read upstream's source of truth. Never a "defer" reason |
| **Additive** | New option in a fork-owned type, no upstream file changed | Allowed; document why |

**"Project axis" is not a forced constraint — name the actual line.** The tenant
layout *does* carry `projectsRoot` (`roots.ts:57,132`), and `ProjectStoreRef` is
just a `MemoryStore | null` with no project binding (`project-context.ts:3`), so
the project *dimension* is expressible. What fails is the **detection** step:
`detectProject()` resolves through `process.cwd()`, `os.homedir()` and
`resolveProjectsRoot()` (`project.ts:99-122`). A host can inject the current
project slug instead — which makes it `blocked-by`, not `not-applicable`. Whenever
you want to write "project axis", name the function and the line it reads.

Note the overlap with §A and the difference in scope: §B's **Forced** is about a
*line of code* that cannot run as written; §A's **not-applicable** is about a
*capability* whose premise is absent. A command with no caller is neither — it
is §A `idle`, and it never justifies editing an upstream file.

Rules that follow: read upstream config numbers (`MemoryConfig` fields), don't
copy them; reuse upstream pure functions (`isCorrection`, `collectMessageParts`,
`pruneOldSessions`, etc.) by import; a capability the host injects must actually
be honored (a switch nobody reads is the same class of bug as an invented default).

## Counterfactual gate (semantic worth)

Ask: **swap the current implementation for a different one — does the field/claim
still have complete meaning, and can a conformance assertion still be written?**

- `dataRetentionDays` → "N-day-old session content is no longer retrievable"
  survives any provider → **policy**, may enter the host contract.
- `nudgeMode` ("review counts turns vs tool calls") → a vector-memory provider
  has no review pace → **mechanism**, never in the contract; stays as provider config.
- A user-valuable capability with no behavioral restatement → reject or defer.

Second gate: **no real consumer, no reserved field.** A capability field with no
consumer is not "future-proofing" — it is an unenforced promise. Wait for a real
product demand, then re-enter with policy language, not the old mechanism name.

**A real, verified gap does not override the counterfactual gate.** On #16 the
markdown-repair surface genuinely had no working repair path (the mutation
observer fires on `save()`, not `loadFromDisk()`, and a non-forced reconcile
skips hash+row-count drift), but repair is SQLite-FTS-specific — a Redis provider
has no mirror to repair — and no product consumes it. "The gap is real" answers
Q1/Q4; it does not turn a mechanism into a policy. 不做 with the corrected reason
beats 不做 with the old hand-wave.

## C6 triad (host-side, when capability is asymmetric)

When a product may depend on a capability some providers lack:

1. provider declares `capabilities.<name>: true` (default false = unsupported;
   no "declare absence" tax on other providers);
2. product manifest declares `agent.memory.requires<Capability>` (a **dependency
   declaration**, not a switch — the host does not fabricate the capability);
3. host emits a mismatch warning at session creation, still opens the session.

Conformance pairs each capability boolean with an assertion. Cost lives in
contract maintenance (one boolean + one assertion per capability), not in every
provider declaring every absence.

## Scenarios where verdicts go stale

A verdict like "depends on #3–#4; nothing to index" becomes a **dead statement**
once #3/#4 land. Before acting on a backlog row, re-verify its rationale against
current code. Re-checking a queue is the cheapest place to catch a wrong verdict
before it mis-prioritizes work.

**Re-read the code path the rationale points to, not just the prerequisite
flags.** "#12: automatic consolidation already covers capacity" was overturned
by the overflow grace window itself — the store deliberately defers the auto
path during grace and tells the writer to consolidate manually, which no in-host
surface can do. A rationale that cites a mechanism must be checked against the
mechanism's current shape; a rationale whose blockers all landed is not the only
stale form.

Three historic false-verdict patterns:

- "Host doesn't call it" → invalid blocker; the point of wiring is often to add
  the host call surface (which then belongs to the host repo's contract work).
  On 2026-11-30 this ruling was applied retroactively and overturned #1/#2/#11
  (procedural skills) in one sweep — **when the decision RULE changes, every row
  decided under the old rule is stale; re-sweep the table, not one row**.
- "Auto-backfill already indexes, so a manual full reindex is redundant" → false
  when the upstream has two distinct paths (bounded incremental vs unbounded
  manual); verify by reading both call chains, not by name similarity.
- "No pollution can occur, so the cleanup is unneeded" → not a verdict without a
  seam test. On backlog #4 this exact assertion was made twice with opposite
  conclusions ("don't wire" then "wire defensively"); a single seam test running
  the upstream prune on a real tenant mirror settled it. A cleanup predicate
  that is selective upstream may be **constant** in the tenant carrier — check
  for the predicate's collapse, not for the pollution's plausibility.

## Merge-conflict avoidance

- Fork: register upstream-file deltas in `divergences.json` with a baseline blob;
  the CI gate (`npm run upstream:check:ci`) blocks unregistered changes. New
  fork-owned files must also be registered — the gate checks additions too.
- Host: add optional fields/methods at the port boundary; keep implementation
  facts (thresholds, file paths, provider names) out of protocol and core. The
  product/fixture owns product facts.

### Merge-drill edge cases learned on the v0.13.1 sync (2026-12-20)

Two situations the drill did not anticipate; record them here so the next sync
does not re-derive the handling under time pressure.

- **`divergences.json` is not JSON-round-trip stable.** The registry is
  hand-formatted; `JSON.stringify(JSON.parse(raw), null, 2)` does not reproduce
  it byte-for-byte (whitespace / key order differ). A baseline re-pin must use
  **targeted literal replacements** — replace only the `upstreamBaseline`,
  `baselineCommit` and each changed `baseBlob` string in place — never a
  load → edit → stringify write, which rewrites the whole file into an unrelated
  diff and hides the real delta. Verify with `node -e "JSON.parse(...)"` plus
  `npm run upstream:check:ci` (`registered N · unregistered 0 · stale 0 ·
  moved-upstream 0`). Registering a new fork-owned markdown file is the same
  targeted append before the closing `]`, with `status: applied`, `risk: new`,
  `baseBlob: null`.
- **Add/add conflict when both sides introduce the same path.** When upstream and
  the fork each add the same file on their own branch (v0.13.1:
  `tests/store/sqlite/driver.test.ts`, fork-side in an earlier commit, upstream
  in #331), Git reports *add/add*, not a content merge — there is no common base
  to diff. Inspect both versions before choosing: keep the fork copy **only if**
  it is a strict superset (here the fork added the Windows EBUSY lock-holder-`exit`
  wait that upstream's plain `holder.kill()` lacks), then register the delta in
  `divergences.json` with upstream's blob as `baseBlob`. Never resolve add/add
  with a blind `git checkout --ours` — confirm the superset relation first, or
  upstream-only test fixes are silently dropped.
- **The fork-delta gate needs two refs, not one.** `scripts/upstream-divergence.mjs`
  originally used a single `baseRef` (default `upstream/main`) for both jobs:
  `readDivergence()` (the `git diff` whose rows become registered / unregistered /
  stale) **and** `upstreamBlob()` (the non-blocking *moved-upstream* probe). That
  is correct only while `upstream/main` still equals the pinned baseline. As soon
  as upstream advances past the synced release (v0.13.1 → `f5bab07`, nine commits
  of Effect refactor + OpenSpec + deletions), CI — which runs `git fetch --tags
  upstream` — sees the moving tip and reports every new upstream file as
  **unregistered fork divergence**, turning the gate red. A red gate of this
  shape is an upstream-ahead signal, not fork drift: confirm by checking whether
  plain `main` is red too (it was), and whether `unregistered` rows are all files
  that simply do not exist at the baseline. Fix by **splitting the refs**: the
  delta diff defaults to `registry.baselineCommit` (the release we synced to;
  `--base` overrides), while `--upstream-ref` (default `upstream/main`) is used
  only by the moved-upstream probe. The probe stays on the moving tip so it keeps
  warning about the merge-conflict surface for the next drill (`moved-upstream`
  is non-blocking, exit 0). Both the script and its workflow are fork-owned, so
  this needs no `divergences.json` delta. Verify locally *after fetching upstream*
  — expect `registered N · unregistered 0 · stale 0 · moved-upstream M`, exit 0.

## Post-merge impact review (after EVERY upstream sync)

The merge drill (`UPSTREAM-MAPPING.md` §4) lands the code; it does not answer the
wiring questions. Run this review **after every upstream sync — a release tag, an
untagged `main` advance, or a plain `git fetch` that turns the fork-delta gate red
with `unregistered` / `moved-upstream` rows**. A red gate is the upstream-ahead
signal, not a fork-drift alarm: it means this review (and usually the drill) is
due. Do it on the merge branch before the release bump. The sync is done when the
dated TASKS row **and** the index update (step 4) both exist — not when CI is green.

1. **Wired capabilities — affected?** Diff the upstream range for engine files
   (`git diff --name-status <old-base>..<new-base> -- src/ tests/`), then trace
   each changed symbol INTO the fork's wired call chains with the inbound graph
   (not grep intuition). State per capability: unaffected / improved / broken,
   with `file:line` evidence plus the full-suite result. A changed **signature**
   is the mandatory check: an added optional parameter is compatible only if
   every fork call site keeps its old arity, and "the code path runs" is never
   evidence that the new behavior is on (the #326 custom-message projection stays
   off because no caller passes a non-empty type list).
2. **What improved?** An upstream fix is free quality for every wired capability
   riding the same engine path. Name the user-visible before/after (which input
   shape failed before, what works now) — it belongs in the release CHANGELOG and
   the host's dependency-bump note.
3. **Newly wireable? Any new candidates?** Two checks: (a) re-run the stale-verdict
   pass above against the new code — a `延后` whose blocker named an upstream defect
   just fixed flips to `wire`; (b) diff the capability surface between bases
   (handler/tool/config/export files AND new config fields, not store internals)
   — new upstream surface becomes a candidate. "No new surface" is also a finding:
   write it explicitly in both the review and the index.
   **Every surfaced candidate must be judged on the spot with BOTH gates** — the
   provider-swap counterfactual and the real-consumer check. Record the verdict in
   the row: `wire` / `planned — blocked by <named gate>` / `not-applicable —
   <named constraint>` / `split — <per-sub-surface verdicts>`. A bare "new todo"
   row is a defect: it turns an engine change into an unearned work item and the
   next reader will treat it as a debt.
   **Check the surface count before choosing a verdict.** One upstream file often
   carries several unrelated sub-surfaces (a runtime hook + a startup migration, a
   handler + its legacy path cleanup). Collapsing them into one `not-applicable`
   silently discards whichever half was expressible — that is how #2 sat as
   "不做" for a release while `resources_discover` was wireable all along
   (`WIRING-CONTRACT.md` §3.3 rule 6). If the sub-surfaces disagree, the verdict
   is `split`, and the row must state each side plus its reason type
   (`forced` / `additive` / `policy-shaped` / `no-consumer`).
   **Never infer "unreachable" from a host-source search.** Ask whether the
   *runtime* fires the path. `resources_discover` is emitted by Pi at
   `agent-session.js:1670` on every session start; grepping the host repo finds
   nothing because the string lives in the runtime. A failed grep is evidence
   about the grep, not about reachability.
4. **Sync the docs — one authority + pointers, in the same PR.** The writing
   order matters: the TASKS row is the fact; the index and the CAP record point
   at it. Writing them in the opposite order is how a second source of truth
   starts.
   - `docs/fork/TASKS.md` **first**: the new candidate becomes a **backlog row**
     carrying its verdict, the named constraint and the re-open condition. Prose
     may mention it but must not be its only home ("mentioned in a paragraph, no
     table row" is how a candidate becomes invisible). Also flip stale verdicts
     with dated evidence and record the sync row.
   - `docs/fork/capability/CAP-NN-*.md`: implementation detail only — the wiring
     sites, `file:line` evidence, the feasibility argument. **No status
     adjudication, no re-open condition.** Update it for newly surfaced
     candidates and for already-wired capabilities whose call sites changed; a
     record still describing pre-merge code will mislead the next "is this
     wired?" query.
   - `docs/fork/CAPABILITY-INDEX.md`: one line per capability — record link,
     `→ TASKS #NN` pointer, multi-tenant property, enablement. Update "Last
     reconciled". If the range added no surface, say so there.
   - A `planned` candidate needs both a blog row and a CAP record, but the
     *reason* lives in the row and the *how* lives in the record. Recording it
     only in a CAP file is the "hidden in a file" defect this order prevents.
   The version line then follows AGENTS.md §Releasing — `<upstream-base>-scoped.1`,
   counter reset **only when upstream tags a release**. An untagged merge keeps the
   current `-scoped.N` and records the base honestly as
   `vX+#<sha> (untagged <sha>)` in `divergences.json`.
   The archived per-sync review (e.g. `UPSTREAM-326-REVIEW.md`) is evidence, not
   an index: it is not counted as a thing to keep in sync afterwards.

Worked example (0.12.0 sync, 2026-11-29, PR #61): the range touched one engine
file (`src/store/fts-query.ts` — #307 quotes hyphenated barewords) plus tests.
Step 1: both wired search faces ride `normalizeFts5Query` — `memory_search` via
`store/sqlite-memory-store.ts:853`, scoped `session_search`/backfill via
`store/session-search.ts:160` — improved, not broken; 79/79 test files green.
Step 2: before, `alpha OR policy-only` died `no such column: only`, the message
unrecognized by `isFts5QueryError` so the #122 retry never ran and the raw SQLite
error surfaced; after, the bareword is quoted and the search returns. Step 3: the
range added zero capability surface (no handler/tool/config/export files) — no
candidate rows, no stale verdict flips. Step 4: TASKS sync row; release
`0.12.0-scoped.1` with N reset per the version rule.

Second example — untagged advance (#326, 2026-12-09, PR #83): `upstream/main`
moved `1588d9e` → `8fc3f1e` with no new tag. The trigger was a **red fork-delta
gate** (`unregistered 13 · moved-upstream 5`), not a release announcement. Step 1:
14 engine files changed, but the three pure functions the fork imports gained
only optional params; inbound traces (`callers_total` 10/10/8, all rows returned)
showed every fork call site kept its old arity — no capability broken. Step 2:
free gains were schema auto-migration and corrected index accounting; the
custom-message projection itself did NOT turn on because no caller passes a
non-empty type list. Step 3: one new candidate (host-designated custom message
types as user input) — feasible and policy-shaped, but **no consumer** at the
host HEAD, so verdict = `planned — blocked by real-consumer gate`, not "todo".
Step 4: TASKS sync row, `CAPABILITY-INDEX.md` CAP-45 planned row, review record
`UPSTREAM-326-REVIEW.md`, divergences re-pinned to `8fc3f1e` labelled
`v0.12.0+#326 (untagged)`; **no version bump** because upstream cut no tag. Gate
went 147/13/0/5 → 144/0/0/0.

## Release-cut doc sync (machine-gated, not memory-gated)

Every release cut moves three single-source-of-truth anchors: `package.json`
version, `PROVIDER_VERSION`, and the CHANGELOG top section. The fork's docs
*quote* those anchors as current state — TASKS.md header
(`Current fork tag: vX`, `Status verified … at <sha>`), the `待 release` markers
on rows the release carries, and the "Official npm state" line. Updating them
from memory is where drift starts: after `0.12.0-scoped.2` shipped (PR #66),
the header still described `scoped.1` and three rows still said 待 release — a
stale tracker actively mis-prioritizes the next session's "what's next".

The host repo solved the same disease across three dep-bumps by machine-gating
it: `docs-boundary.test.ts` rules ④/⑤ (`agentchat-plugin-wiring`) reconcile
docs' version claims against `package.json` in CI, with a history-marker
exemption so milestone prose is not false-flagged. The fork port keeps the same
three design decisions:

1. **Gate only what is checkable in one commit.** `tests/fork/docs-sync.test.ts`
   (runs inside CI's `npm test`) asserts package.json ↔ PROVIDER_VERSION ↔
   CHANGELOG top ↔ TASKS header tag are one version. npm dist-tags are external
   registry state — no same-commit truth exists — so they go to the
   `docs/PUBLISHING.md` §Fork line checklist as a post-publish verification step
   instead of a fake assertion.
2. **Update inside the release PR.** The checklist's step 3 flips the header and
   the `待 release` markers before the tag is cut; the guard then proves it.
   Docs sync is a release step, not later archaeology.
3. **Exempt by marker, not by file.** A row keeping `待 release` while its
   version has shipped must fail; genuine history prose (dated sync rows,
   "released in …" notes) already carries date/version markers and never uses
   the live marker form. The guard also self-tests that its matchers catch drift
   (the host's 规则④/⑤自检 pattern) — a guard that silently stopped matching is
   worse than no guard.

**Narrative summary paragraphs and cross-repo claims are the two shapes the
version-anchor rules cannot see — both escaped on 2026-11-30 and both are now
part of the flip sweep:**

- **Prose restating the table.** The assessment summary ("remaining 延后 rows
  are …") duplicates verdict-table state in free text; rows flipping to
  已发布/已实现 left it naming them as 延后. `docs-sync.test.ts` rule ⑤ now
  machine-checks the exact contradiction (summary-listed row ∩ released row
  must be empty) — any *new* restating paragraph added later must either get
  its own rule or be rewritten to point at the table instead of copying it.
- **Host-repo state quoted in fork docs.** Lines like "agent-chat packages are
  at vX" have no same-commit truth here — rule ⑤-style gating would be a fake
  assertion, so they stay checklist items: whenever a wiring sweep touches a
  row whose design/verdict references host state, `git log` the host repo and
  re-verify the quoted version/state word before the PR (the `v0.8.0` claim
  survived three host releases because nobody re-read it at a touch point).
  The fuller discipline: when *answering* "what's next" from the tracker, any
  host-side claim in the answer gets verified against the host repo's HEAD
  first — a tracker written days ago quotes the host as it was, not as it is.

Sweep order for the flip: header tag + verified-date line → per-row live
markers → summary prose (rule ⑤ red = this step was skipped) → host-state
quotes (manual, against host HEAD) → Analyse-cell follow-ups closed by the
same PR get their "worth adding" note flipped to a dated CLOSED pointer.

When wiring lands a row onto a pending release, the same PR that flips
`延后/采纳 → 已实现（待 release）` is where the row is later reconciled: the
release PR flips it to `已发布 vX` (rule: live-marker + released-version is the
failure shape the guard cannot see per-row, so keep the marker text exact —
`待 release` — for any future per-row gate).
