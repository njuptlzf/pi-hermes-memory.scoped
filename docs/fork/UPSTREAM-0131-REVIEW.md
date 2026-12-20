# Post-merge impact review — upstream 0.13.1 (2026-12-20)

> **Trigger.** PR #103 (`session_files` + custom message types + Windows test
> cleanup) went red on `Fork delta vs upstream`: upstream had advanced from
> `v0.13.0` to `v0.13.1` while the PR was open, so the gate — which compares the
> working tree to **`upstream/main`**, not the last merged tag — surfaced 8
> `moved-upstream` rows on an unrelated PR. User decision (2026-12-20): full sync
> first (merge drill + re-pin baselines), then keep the PR green. No fork version
> bump and no npm release: this absorbs an upstream tagged release; the fork tag
> stays `v0.13.0-scoped.3` until a separate release.

## Input diff

`v0.13.0` (fork's base, `dd852f8`) → `v0.13.1` (`18a863a`): **5 commits**, four
of them substantive. 28 files, +2625/−99; the bulk is store-internal skill /
memory tests.

| Commit | What |
|---|---|
| `0932090` | #333 — `/memory-pin` subcommand parsing + standing budget/comment validation |
| `adb2117` | **#329 — `projectSkillsLocation: "home"\|"repo"`; store project skills in the worktree** |
| `1260619` | #284 — fire the overflow trigger in `policy-only` mode (new `overflow-episodes.ts`) |
| `1a13693` | #291/#295 — literal fallback for multi-term short-CJK queries |
| `18a863a` | release prep for 0.13.1 (CHANGELOG / package files only) |

Real change: **one new config field**, **three behavioral fixes**, and one new
store module (overflow episodes). No handler, tool or command was added or
removed.

## Q1 — Are wired capabilities affected?

**No signature break.** Every changed export gained trailing optional
parameters, and the scoped layer does not call any of the changed symbols.
Verified over `src/scoped/**/*.ts` and `tests/scoped/**/*.ts`:

| Changed upstream export | Shape change | Scoped caller | Verdict |
|---|---|---|---|
| `resolveProjectSkillDiscovery`, `registerProjectSkillDiscoveryHandler` | +trailing optional `location`/`trusted` | none — scoped registers `resources_discover` inline (`entry.ts:675`, documented at `:668` as deliberately not reusing upstream) | **unaffected** |
| `SkillStore.setProjectContext` | +2 optional params | none — scoped builds `SkillStore` with `projectSkillsDir: null` / `projectName: null` (`tenant-core.ts:147-154`), never calls it | **unaffected** |
| `searchMemories`, `registerStandingPinCommand`, `StandingInstructions.add/render`, `MemoryStore.add` | unchanged | `retrieval.ts:96`, `entry.ts:723` keep their arity | **unaffected** |
| new: `runOverflowSweep`, `OverflowSweepResult`, `ProjectContextOptions`, `rewriteFrontmatter`, `ProjectSkillsLocation` | new exports, no old callers | none | **no caller to break** |

`npm run check` passed on the merged tree before any scoped edit — the strongest
single signal that no interface broke. All line numbers above are from the
merged working tree.

Evidence, all green: `npm run check` clean, `upstream:check:ci`
**165 / 0 / 0 / 0** (two new fork-owned docs registered — this review + CAP-46),
docs-sync **16/16**, full suite **88/88**.

## Q2 — What improved for free?

- **Multi-term short-CJK search** (#291/#295): the natural-language path now
  ends with the literal fallback using the *same* normalized terms the FTS query
  used (`collectNaturalLanguageTerms`, exported at `fts-query.ts:93`), with a
  bounded OR chain (32 terms / 256 chars each) and correct `target` scoping via
  `buildSearchTargetConditions`. The scoped retrieval path calls
  `searchMemories` unchanged (`retrieval.ts:96`), so CAP-02 memory search and the
  tenant mirror search inherit the fix without a scoped edit.
- **`/memory-pin` parsing + validation** (#333): only bare `list`/`clear` and a
  single-number `remove` are treated as subcommands; `#`-prefixed pins are
  rejected instead of silently lost on reload; a rule set that exactly fills
  the standing budget is injected instead of being cut at render time. The
  wired `/memory-pin` (TASKS #9) inherits all three.
- **Frontmatter-preserving skill edits** (#329): `patch`/`update` rewrite only
  the keys they change, keeping `license`, `allowed-tools`, nested `metadata`,
  folded descriptions and CRLF line endings byte-identical. The wired skill
  store and `/memory-skills` command (TASKS #11) inherit this.
- **Overflow episode recording** (#284): `policy-only` writes now record an
  episode instead of letting the store grow unbounded. **Caveat:** the sweep
  itself (`runOverflowSweep()`) is called only from the Pi entry
  (`src/index.ts:260` / `:343`) at session start; the scoped adapter has no
  caller. The episode sidecar is written for scoped stores, but no scoped sweep
  currently consumes it. This is noted as a "no scoped caller" caveat, not a
  new capability — the sweep is a store internal, not a handler/tool/config
  surface.

## Q3 — Newly wireable / new candidates?

**One new candidate: `projectSkillsLocation`** (new config field in
`src/types.ts:28`/`:160`, validator `src/config.ts:29,73-74`, default `"home"`
`:121`). Judged with both gates:

- **Gate 1 (provider-swap counterfactual):** passes — "where project skills live
  on disk" is a filesystem-policy question independent of the SQLite memory
  provider.
- **Gate 2 (real consumer):** fails for the `repo` half. Scoped builds
  `SkillStore` with `projectSkillsDir: null` / `projectName: null`, never calls
  `setProjectContext`, and its discovery returns only `[layout.skillsDir]`
  (`entry.ts:677-679`). Repo mode needs `<worktreeTop>/.agents/skills` plus Pi's
  `isProjectTrusted(ctx)` signal (`index.ts:106-127,391`); a tenant root has
  neither — the fork's project axis is a host-injected slug (`entry.ts:290`,
  `provider.ts`), not a git worktree path with a trust flag (TASKS #7/#14).

Verdict: **split** — `home` (default) is already the effective scoped behavior
(no code change, skills under the tenant root); `repo` is
**not-applicable — no worktree path / Pi project-trust signal inside a tenant
boundary**. Re-open if a host injects a per-tenant worktree root *and* a trust
signal. Recorded as TASKS **#27** and CAP-46; index pointer added.

No other new surface became a candidate: the remaining new exports
(`rewriteFrontmatter`, `collectNaturalLanguageTerms`, `runOverflowSweep`,
overflow-episodes helpers, `ProjectContextOptions`) are store internals, which
the drill explicitly excludes.

## Q4 — Tracker / index update

- `TASKS.md`: header records upstream **0.13.1 absorbed 2026-12-20** without a
  fork version bump (fork stays `v0.13.0-scoped.3` — no behavior change reaches
  a host); new dated sync-review section; new split backlog row **#27**.
- `docs/fork/capability/CAP-46-project-skills-location.md` (new, implementation
  detail only) + one pointer line in `CAPABILITY-INDEX.md`.
- `docs/fork/divergences.json`: baseline re-pinned to `v0.13.1` /
  `18a863a0b87fd369e95df2eb33fc1a04090282a9`, every moved `baseBlob` updated,
  and two new fork-owned files registered (this review + CAP-46). A new entry
  registers the Windows-only skip in `tests/store/skill-store.test.ts`.
- `docs/fork/REGISTRATION-SURFACE.md`: all upstream line anchors re-anchored to
  the v0.13.1 `src/index.ts`; `tests/fork/docs-sync.test.ts` rule ⑪ spot-check
  anchors updated to match (`index.ts:144` / `:379`).
- `CHANGELOG.md`: two merge-resolution defects fixed — the fork's
  `[0.13.0-scoped.3]` skill-discovery note was restored under its own header
  (it had been mislabeled under upstream's `[0.13.0]`), and a duplicated SQLite
  `### Changed` block was removed. No new release section: upstream's notes are
  recorded under the upstream `[0.13.1]` header already in the file.

## Merge conflicts — 3, all resolved by keeping the fork side

Git reported conflicts in `package.json`, `package-lock.json` and
`tests/store/sqlite/driver.test.ts`. All three were resolved with
`git checkout --ours` (keep fork identity / portability fix):

| File | Resolution |
|---|---|
| `package.json` | kept fork name `@njuptlzf/…`, version `0.13.0-scoped.3`, `exports`/`scripts`; upstream had only moved the version to `0.13.1` |
| `package-lock.json` | kept the fork identity block (CRLF preserved so the diff stays small) |
| `tests/store/sqlite/driver.test.ts` | **add/add conflict** — both branches added this file independently (fork in `2a7de55`, upstream in #331). The fork version is a superset: it adds the Windows EBUSY fix (await the lock-holder `exit` before temp-dir cleanup). Upstream's side was just `holder.kill()`. Kept the fork version; the divergence was already registered against upstream's blob. |

## One fork-side fix the merge required

Two upstream test files failed on Windows after the merge, both platform-only:

- `tests/project.test.ts` — new "repo skills directory" cases used
  `fs.rmSync(root, { recursive, force })` on paths with read-only git objects;
  replaced all five with the fork's `removeTestTree()` helper.
- `tests/store/skill-store.test.ts` — upstream v0.13.1 added five POSIX-only
  containment cases (`fs.symlink`, which needs Developer Mode on Windows, and a
  `chmod 0o555` source dir with POSIX rename semantics); gated all five with
  `{ skip: process.platform === "win32" }`. Assertions and engine behavior are
  unchanged — only the platform gate, registered in `divergences.json`.

Both fail **only** on Windows; upstream CI (Linux) never sees them. They are the
same class as the prior Windows-only test fixes.

## Risk carried forward

- `projectSkillsLocation: "repo"` stays dormant in the tenant adapter. If a
  host ever needs repo-committed tenant skills, that is a new wiring task with
  its own design record — re-open condition is in TASKS #27.
- The overflow episode sidecar is now written for scoped stores but has no
  scoped sweep caller; a host wanting policy-only consolidation must call the
  store-level `runOverflowSweep()` itself. Noted, not wired.
- The gate's base is `upstream/main`, not the last tag. Any PR opened while
  upstream is ahead will go red for reasons unrelated to that PR. That is by
  design (it is what forced this drill), but "gate red" alone does not identify
  a real defect — read the offender list.

## Coverage notes

- The re-pin touched `docs/fork/divergences.json` (baseline + 10 `baseBlob`s +
  one new entry). The file is *not* byte-identical to a `JSON.stringify(obj,
  null, 2)` round-trip, so the re-pin had to use targeted literal replacements
  rather than a load/edit/stringify write — see the SKILL note.
- `upstream:check:ci` runs with `--no-fetch`, so it reads the **local**
  `upstream/main`. A locally-green gate is not proof CI will be green against a
  freshly fetched `upstream/main`; CI fetches. This drill was triggered by
  exactly that gap.
