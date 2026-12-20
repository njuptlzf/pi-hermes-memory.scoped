# CAP-46 — `projectSkillsLocation: "home" | "repo"`

| Field | Value |
|---|---|
| **Verdict** | → TASKS #27 (不做) — pointer only; the fact lives in `TASKS.md`. **split**: home (default) already effective; repo not-applicable. |
| **Multi-tenant** | home: **applicable** (already the effective scoped behavior). repo: **not-applicable** — no git-worktree path / Pi project-trust signal inside a tenant boundary. |
| **Upstream surface** | `MemoryConfig.projectSkillsLocation` (`src/types.ts:28,160`; validator `src/config.ts:29,73-74`; default `"home"` `:121`); `SkillStore.setProjectContext` (`src/store/skill-store.ts:286`); `resolveProjectSkillDiscovery` / `registerProjectSkillDiscoveryHandler` (`src/index.ts:93,119,391`), `isProjectTrusted(ctx)` (`src/index.ts:72`) |
| **Fork state today** | home: effective by default — skills under `layout.skillsDir` inside the tenant root; `SkillStore` built with `projectSkillsDir: null` / `projectName: null` (`src/scoped/tenant-core.ts:147-154`), `setProjectContext` never called, discovery returns `[layout.skillsDir]` (`src/scoped/entry.ts:677-679`). repo: not wired (not-applicable). |
| **Enablement** | `config.projectSkillsLocation` (upstream `MemoryConfig` field, `"home"` default). In a tenant only `"home"` has meaning; `"repo"` stays dormant. |
| **Design record** | `docs/fork/UPSTREAM-0131-REVIEW.md` §Q3 |

## 1. What it does

A new upstream `MemoryConfig` field decides where *project skills* are stored:

- `"home"` (default) — under the project's memory directory
  (`~/.pi/agent/projects-memory/<project>/skills/<slug>/SKILL.md` upstream).
- `"repo"` — under `<worktreeTop>/.agents/skills/<slug>/SKILL.md`, committable and
  team-shared. Pi discovers `.agents/skills` natively from the cwd up to the git
  root, so upstream does not add that path itself; writes there are refused
  unless `ctx.isProjectTrusted()` reports trust (`src/types.ts:18-27`,
  `src/constants.ts:445`).

`SkillStore.setProjectContext` and the discovery helpers gained optional
`location` / `trusted` parameters to realize the two modes
(`src/store/skill-store.ts:286`, `src/index.ts:93,119,391`).

## 2. Is it applicable to a multi-tenant fork?

**Split verdict — the two values answer differently.**

- **`"home"` → applicable, and already effective.** The home store is the tenant
  root's own skills directory. Scoped builds `SkillStore` with `projectSkillsDir:
  null` / `projectName: null` (`src/scoped/tenant-core.ts:147-154`), never calls
  `setProjectContext`, and `resources_discover` returns only `[layout.skillsDir]`
  (`src/scoped/entry.ts:677-679`, CAP-43). That is exactly the `"home"` behavior;
  no code change is needed. No upstream file is touched — the field is simply
  inert at its default. This is additive-with-constraint, not a rewrite.
- **`"repo"` → not-applicable.** Repo mode structurally needs a
  `<worktreeTop>/.agents/skills` directory derived from a git worktree top, plus
  Pi's `isProjectTrusted(ctx)` trust signal (`src/index.ts:72,106-127,391`). A
  tenant root has neither: the project axis is a host-injected slug
  (`src/scoped/entry.ts:290`, `src/scoped/provider.ts`), not a git worktree path
  with a trust flag (TASKS #7 / #14). No forced rewrite can manufacture a
  worktree top or a trust probe the host never supplies, so there is no real gap
  to close — the class is **not-applicable**, not `idle`.

Gate 1 (provider-swap counterfactual) passes for the field itself: "where project
skills live on disk" is a filesystem-policy question independent of the SQLite
memory provider. Gate 2 (real consumer) is what separates the halves: the home
half has an effective consumer, the repo half has no signal to drive it.

## 3. Fork state today

home is effective by default; repo is dormant. Concretely:

- `src/scoped/tenant-core.ts:147-154` — `new SkillStore({ ... projectSkillsDir:
  null, projectName: null, ... })`.
- `src/scoped/entry.ts:677-679` — discovery returns `{ skillPaths:
  [layout.skillsDir] }`, gated by `config.skillsEnabled`.
- `setProjectContext` is never called anywhere under `src/scoped/`.
- `config.projectSkillsLocation` exists in the folded config but no scoped site
  reads it. With `"home"` (default) that is the correct behavior; with `"repo"`
  it is intentionally inert.

Pinned indirectly by `tests/scoped/skills.test.ts` cases 7–8 (discovery announces
only the tenant root). No new test is required for the home half — behavior is
unchanged. Re-opening the repo half would require new tests (see §8).

## 4. What is missing

Nothing for the home half — it already works. For the repo half there is no gap
that a fork-side change could close: the two inputs it needs (a worktree top and
a Pi project-trust flag) do not exist inside a tenant boundary. This is recorded
as 不做, not as a deferred to-do, because there is no known future host change
that would make it applicable without first changing the tenant contract (§8).

## 5. How to turn it on

`config.projectSkillsLocation` (upstream `MemoryConfig` field, folded through
`foldConfig` at `src/scoped/tenant-core.ts:95-112`). In a tenant:

- leave it at `"home"` (default) — skills live under `layout.skillsDir`; or
- set `"repo"` — accepted by the validator but has no effect, because the tenant
  root is not a git worktree and the host supplies no `isProjectTrusted` signal.

## 6. What capability it adds

For home: nothing new — it is the status quo, documented so a reader can see the
new upstream field was assessed rather than silently ignored.

For repo: nothing in a tenant, because the required host surface is absent. A
host that *did* inject a per-tenant worktree root and a trust signal would gain
committable, team-shared project skills without an upstream code change; that is
the re-open condition, not a current capability.

Measurement face: no new tests for home (behavior unchanged); the repo half is
not measurable in a tenant and therefore carries no test obligation.

## 7. How the code implements it

No fork code was written for this candidate. The relevant upstream chain, for
reference:

```
config.projectSkillsLocation ("home" | "repo")
  → types.ts:28,160 / config.ts:29,73-74,121 (validator + default)
  → index.ts:145,207  resolveProjectSkillDiscovery(skillStore, projectsMemoryDir, cwd, location, trusted)
      → index.ts:93-127  pick writeDir/readDirs; skillStore.setProjectContext(...)
      → store/skill-store.ts:286  bind project roots
  → index.ts:391  registerProjectSkillDiscoveryHandler(..., config.projectSkillsLocation)
      → index.ts:106-127  isProjectTrusted(ctx) gate for repo writes
```

The scoped chain deliberately does **not** enter this path: skills stay at
`layout.skillsDir`, discovered at `src/scoped/entry.ts:677-679`. Upstream files
touched when assessed: **none**.

## 8. If not supported: why — and the re-open condition

The repo half is 不做 as **not-applicable** (`UPSTREAM-0131-REVIEW.md` §Q3), not
`forbidden` and not `idle`:

- not `forbidden` — no upstream line scopes the repo channel away from a host;
  the constraint is that a tenant has no worktree top / trust probe to feed it.
- not `idle` — there is no queued caller waiting; the host cannot inject the two
  inputs today.

Re-open **only if** a host injects both (a) a per-tenant git-worktree root and
(b) an `isProjectTrusted`-equivalent trust signal. Then `setProjectContext` and
`resolveProjectSkillDiscovery` can be called from fork-owned code with those
injected values, and new seam tests must cover: `"repo"` writes land under the
injected root, writes are refused when the trust signal is false, and `"home"`
still returns only `[layout.skillsDir]`. Until then the row stays 不做 and this
record stays a pointer to it.
