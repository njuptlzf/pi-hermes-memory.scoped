/**
 * Scoped (multi-tenant) entry for pi-hermes-memory.
 *
 * What this is: the tenant-safe composition of hermes' memory core — one
 * `MemoryStore` per scope, a cross-scope profile store per user, one SQLite
 * FTS5 mirror per scope, the write tool, the `memory_search` read tool, a
 * policy prompt built from what is actually mounted, verbatim current-session
 * recall (`session_search` + live turn indexing, `src/scoped/session-search.ts`),
 * the nine user-facing commands a tenant can serve (see the §9 block in `mount`),
 * and — when the host injects `complete` — correction detection
 * (`src/scoped/correction.ts`) plus background review and session flush
 * (`src/scoped/review-flush.ts`), all three sharing one background gate so
 * their writes never overlap.
 *
 * Two of the full entry's mechanisms are replaced rather than copied, for
 * contract requirements of an in-process host, not preferences:
 *
 *   1. The full entry reads `process.env` / `os.homedir()` (host owns configuration).
 *   2. Its background work spawns a `pi` child process, but an in-process host
 *      owns process lifetime; review/flush here use the injected completion
 *      callback instead (see review-flush.ts).
 *
 * What this is NOT, and why (each verified, not assumed):
 *
 *   - `/memory-sync-markdown` is absent because its handler scans an
 *     `AGENT_ROOT` legacy layout (`sync-markdown-memories.ts:52-72`).
 *     `/memory-switch-project` was in the same list until backlog #14: its
 *     handler is a read-only listing whose only two tenant-hostile facts are the
 *     `AGENT_ROOT` root and `process.cwd()` (`switch-project.ts:22`, `:70`), so it
 *     now ships as `src/scoped/switch-project-command.ts` with both injected.
 *   - `/memory-consolidate` and `/memory-index-sessions` ship as fork-owned
 *     ports (`src/scoped/maintenance-commands.ts`): upstream's handlers are a
 *     subprocess / second-LLM transport and an `AGENT_ROOT` session scan
 *     (`auto-consolidate.ts:321-450`, `index-sessions.ts:14,45-51`), which is
 *     the forced constraint — NOT "the command form has no consumer" (backlog
 *     #12/#18 judgement fix, 2026-12-22). Each port runs the SAME pass as its
 *     handle method (`compact()` / `reindexSessions()`).
 *   - The other nine commands ARE registered (see the §9 block in `mount`).
 *     An earlier version of this header claimed commands were "a TUI-only
 *     surface" whose output went through `pi.sendMessage()`. Both halves were
 *     false: registration is mode-independent and handlers speak `ctx.ui`,
 *     which every deployed host bridges.
 *
 * The search mirror is deliberately per-scope and lives under `memoryDir`: the
 * host's `runtimeRoot` is shared across tenants and must never hold a tenant's
 * memory index, and SQLite files are the one resource that outlives a `close()`
 * on Windows unless released explicitly (see dispose/erase).
 *
 * Two halves, split on purpose: `openScopedHermesMemory()` builds the tenant
 * (stores, prompt text, erasure) and needs no pi; `handle.mount(pi)` attaches
 * tools and hooks. A host that assembles its own system prompt can therefore ask
 * for the memory section before pi binds anything, which is the order
 * `createAgentSession` actually uses.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync } from "node:fs";
import * as path from "node:path";
import { consolidateViaCompletion } from "./consolidation.js";
import { createOverflowEpisodeSweep } from "./overflow-sweep.js";
import {
  runScopedCompaction,
  type CompactionPass,
  type CompactionTarget,
  type ScopedCompactionResult,
} from "./compaction.js";
import { setupScopedReviewFlush, type NudgeMode } from "./review-flush.js";
import { setupScopedCorrectionDetector } from "./correction.js";
import { attachScopedSessionIndex, mountScopedSessionSearch, startScopedHistoryBackfill, reindexScopedHistory } from "./session-search.js";
import type { SessionBackfillStats } from "./session-search.js";
import { getSessionStats, retentionCutoffMs } from "../store/session-indexer.js";
import { runScopedSessionRetention } from "./session-retention.js";
import type { MemoryCompletion } from "./completion-types.js";
import type { MemoryHistoryPort } from "./history-types.js";
import { guardCompletion, type CompletionLimits } from "./completion-guard.js";
import { registerMemorySearchTool } from "../tools/memory-search-tool.js";
import { registerMemoryTool, type MemoryToolSyncHints } from "../tools/memory-tool.js";
import { registerSkillTool } from "../tools/skill-tool.js";
// Upstream's user-facing commands (src/index.ts §"9. Register commands").
// Ported here because every one of them runs inside a tenant: each needs only a
// store / dbManager / injected config and speaks through `ctx.ui`, which the
// host bridges. The three that are NOT ported are named at the mount site with
// the constraint that excludes them.
import { registerInsightsCommand } from "../handlers/insights.js";
import { registerSkillsCommand } from "../handlers/skills-command.js";
import { registerInterviewCommand } from "../handlers/interview.js";
import { registerLearnMemoryCommand, type LearnMemoryLineOverride } from "../handlers/learn-memory.js";
import { registerPreviewContextCommand } from "../handlers/preview-context.js";
import { registerStandingPinCommand } from "../handlers/standing-pin.js";
import { attachRetrieval, type RetrievalBudget } from "./retrieval.js";
import { MemoryStore } from "../store/memory-store.js";
import type { SkillStore } from "../store/skill-store.js";
import { registerSwitchProjectCommand } from "./switch-project-command.js";
import { registerConsolidateCommand, registerIndexSessionsCommand } from "./maintenance-commands.js";
import { AtomicLockCoordinator } from "../store/atomic-lock-coordinator.js";
import type { MemoryConfig, SkillIndex } from "../types.js";
import { replaceOwnedBlocks } from "./prompt-blocks.js";
import { buildScopedMemoryPolicy } from "./policy.js";
import {
  acquireTenantCore,
  eraseTenantCore,
  releaseTenantView,
} from "./tenant-core.js";
import { resolveScopedRoots, type ScopedLayout, type ScopedRootInput, type ScopedRoots } from "./roots.js";
import {
  createScopedTelemetry,
  instrumentToolRegistration,
  type ScopedMetricsSnapshot,
  type ScopedTelemetry,
} from "./observability.js";

/**
 * Mirror-drift wording for this entry (backlog #16).
 *
 * Upstream's three drift warnings end with "Run /memory-sync-markdown", which
 * upstream always registers. This entry does not register it — the handler
 * scans an `AGENT_ROOT` legacy layout (`sync-markdown-memories.ts:52-72`) that
 * has no tenant equivalent — so the instruction is a phantom: following it
 * yields "unknown command". The replacement states only what is true here:
 * the Markdown write landed, the mirror may lag, and this surface has no
 * repair command. It deliberately does NOT say "reopen to repair": open-time
 * reconciliation skips when hash and row count both match
 * (`sqlite-memory-store.ts:528-544`), so that promise would be false.
 */
const SCOPED_SYNC_HINTS: MemoryToolSyncHints = {
  noMatchingRowOnReplace:
    "Saved to Markdown, but no matching SQLite memory row was updated, so search may not reflect the new text. The Markdown file is the source of truth; this deployment exposes no mirror-repair command.",
  noMatchingRowOnRemove:
    "Saved to Markdown, but no matching SQLite memory row was removed, so search may still return the old entry. The Markdown file is the source of truth; this deployment exposes no mirror-repair command.",
  degradedRepair: (detail) =>
    `Saved to Markdown. Search may be temporarily unavailable (FTS5 index error: ${detail}). The Markdown file is the source of truth; this deployment exposes no mirror-repair command.`,
};

/**
 * Repair hint for the project store (backlog #7).
 *
 * The project store is Markdown-only: detection is the host's job here, so there
 * is no per-project SQLite mirror to reconcile, and this deployment exposes no
 * repair command either way. The text must not promise a repair path that does
 * not exist.
 */
const SCOPED_PROJECT_REPAIR_HINT =
  "Saved to project Markdown. This tenant exposes no mirror-repair command; the project store has no search index.";

/**
 * Tenant wording for `/learn-memory-tool` (`src/handlers/learn-memory.ts`).
 *
 * The guide is written for upstream's machine-wide install, so three kinds of
 * line are false inside a tenant:
 *
 * - Commands this entry never registers — `/memory-sync-markdown`, and only
 *   that one since backlog #12/#18 ported the other two: their rows
 *   ("Manually trigger memory cleanup", "Import past sessions for search") are
 *   now true here, because the ports run the pass through the injected
 *   `complete` / the injected history port. A guide that teaches an
 *   unregistered command sends the user to "unknown command".
 *   `/memory-switch-project` left this list with backlog #14: it is registered,
 *   and its row — "List all project memories" — is exactly what the scoped
 *   command does.
 * - The `~/.pi/agent/memory/` location and the `projects-memory/<project>/`
 *   path: the host hands this entry a root, and the tenant's project layout is
 *   `<root>/projects/<slug>` (backlog #7), never the machine-wide
 *   `projects-memory/` directory. The real path is host-computed — the
 *   replacement says so instead of printing a path that does not exist here.
 * - `memoryMode="legacy-inject"`: a second prompt-injection mode this entry does
 *   not have (it always injects the compact policy block, `policy.ts`).
 *
 * Replacements deliberately name no unregistered command and no `legacy`
 * concept, so `tests/scoped/commands.test.ts` can assert their absence outright
 * rather than matching wording. Dropped lines are dropped whole (the ASCII boxes
 * stay closed); every `match` is a substring of a real upstream line, which that
 * test also guards — a dead override would silently re-expose the phantom.
 */
export const SCOPED_LEARN_OVERRIDES: readonly LearnMemoryLineOverride[] = [
  // Tools Available: there is no project target to save to (backlog #7), and the
  // mirror holds this tenant's sessions only, not every session on the machine.
  { match: "    Targets: memory, user, failure, project", replacement: "    Targets: memory, user, failure" },
  { match: "    Search past conversations across all sessions", replacement: "    Search past conversations in this tenant" },
  // Commands: the one that is not registered here (see the block below).
  // `/memory-consolidate` and `/memory-index-sessions` left this list with
  // backlog #12/#18 — both are registered now, so their upstream rows are true.
  { match: "/memory-sync-markdown Backfill Markdown memories into SQLite", replacement: null },
  // /memory-preview-context IS registered, but there are no legacy blocks here.
  { match: "/memory-preview-context Show memory policy or legacy prompt blocks", replacement: "  /memory-preview-context Show the memory policy block" },
  // How Memory Flows: steps 1-8 are true for a tenant; the legacy tail is not.
  { match: "Legacy mode: set memoryMode", replacement: "  This tenant always injects the compact policy block." },
  { match: "MEMORY.md, USER.md, project memory, and failure prompt blocks.", replacement: "  There is no second injection mode to switch to." },
  // Architecture: drop the project-axis row and the phantom backfill row from
  // the "Searchable on Demand" box, then replace its legacy tail.
  { match: "projects-memory/<project>/MEMORY.md", replacement: null },
  { match: "/memory-sync-markdown (backfill old md)", replacement: null },
  { match: "Legacy mode can still inject full memory blocks for users", replacement: "  This tenant always injects the compact policy block." },
  { match: "who explicitly opt into memoryMode", replacement: null },
  // Troubleshooting: all three repair paths point at commands this entry lacks.
  { match: "→ /memory-sync-markdown to import older Markdown entries", replacement: "    → The mirror re-seeds every time this tenant opens" },
  { match: "→ Files at ~/.pi/agent/memory/ (plain markdown)", replacement: "    → Markdown files live under this tenant's root (ask the host for the path)" },
];

/** The one override whose truth depends on this view's project binding. */
const TARGETS_OVERRIDE_MATCH = "    Targets: memory, user, failure, project";

/**
 * Overrides for one mount, resolved from the view's project binding.
 *
 * The "Targets" row stops being a phantom once the host injects a project slug
 * (backlog #7): the memory tool really accepts `target: "project"` then, and
 * `promptSection()` advertises it through `hasProjectStore`, so the guide must
 * not keep deleting the row. Every other override is binding-independent.
 */
export function scopedLearnOverrides(hasProject: boolean): readonly LearnMemoryLineOverride[] {
  return hasProject
    ? SCOPED_LEARN_OVERRIDES.filter((override) => override.match !== TARGETS_OVERRIDE_MATCH)
    : SCOPED_LEARN_OVERRIDES;
}

/**
 * Host-supplied policy knobs.
 *
 * Two transports, and only one of them is `MemoryConfig` (design record
 * `docs/fork/P4-TUNING-DESIGN.md` §4.2.1):
 *
 * - Fields with a `MemoryConfig` counterpart (`reviewEveryTurns`,
 *   `nudgeToolCalls`, `recentMessages`) are folded into `config` below.
 * - `nudgeMode` and `minUserTurnsBeforeReview` have no config field; they are
 *   additive and MUST be passed explicitly where review-flush is mounted.
 *   Folding them into `config` would silently drop them.
 */
export interface ScopedMemoryTuning {
  /** `"turn" | "tool" | "either"`. Default `"either"` (upstream semantics). */
  readonly nudgeMode?: NudgeMode;
  /** Minimum user messages before any review. Default 3. */
  readonly minUserTurnsBeforeReview?: number;
  /** Turns between reviews; maps to `config.nudgeInterval`. */
  readonly reviewEveryTurns?: number;
  /** Tool calls that also trigger a review; maps to `config.nudgeToolCalls`. */
  readonly nudgeToolCalls?: number;
  /** Recent messages in the review prompt; maps to `config.reviewRecentMessages`. */
  readonly recentMessages?: number;
  /**
   * Enable background review and session flush. Maps to
   * `config.reviewEnabled`; upstream default true. A provider-loaded host has
   * no other route to this switch — `review-flush.ts` honours the config field
   * but `ProviderContext` has no `config` passthrough (P5 §8 R8 / PR-A).
   */
  readonly reviewEnabled?: boolean;
  /**
   * Inject this user's pinned `STANDING.md` into every prompt section.
   * Maps to `config.standingInstructionsEnabled`; upstream default true
   * (P5 §4.2). The switch lives here because upstream's config file is
   * AGENT_ROOT-bound and unreachable from a multi-tenant host.
   */
  readonly standingInstructions?: boolean;
  /**
   * Mount `session_search` and index the current session. Default true.
   * Additive (SESSION-SEARCH-DESIGN.md §4.1): upstream's `SessionSearchConfig`
   * has no enable bit — only `variant` — so this cannot fold into `config`
   * (Chain B). The agent-chat host does not pass `tuning` today, so on that
   * path the tool is always mounted; the switch is the opt-out for direct
   * `openScopedHermesMemory` users and tests.
   */
  readonly sessionSearch?: boolean;
  /**
   * Days to keep indexed session rows; maps to
   * `config.sessionRetentionDays` (Chain A — the field exists upstream,
   * default 0 = prune disabled; PR #36 shipped the prune, this makes the
   * knob reachable without a raw `config` object). The agent-chat host
   * injects the same policy through `ScopedHermesOptions.policy` instead —
   * where both are present, `policy` wins (host governance outranks a
   * caller knob). Design: agent-chat `docs/design/记忆数据保留政策设计稿.md`.
   */
  readonly retentionDays?: number;
}

export interface ScopedHermesOptions extends ScopedRootInput {
  /** Overrides spread on top of `defaultMemoryConfig()`. Never read from disk. */
  readonly config?: Partial<MemoryConfig>;
  /**
   * Host-supplied policy knobs. Config-mapped fields merge into `config`;
   * additive fields (`nudgeMode`, `minUserTurnsBeforeReview`) are passed
   * explicitly to the review/flush mount.
   */
  readonly tuning?: ScopedMemoryTuning;
  /**
   * Host-declared data-governance requirements (agent-chat
   * `MemoryPolicy`, structurally mirrored — no host SDK import). Currently
   * one field: `dataRetentionDays`, folded into
   * `config.sessionRetentionDays` below. Where `policy` and
   * `tuning.retentionDays` disagree, `policy` wins: a host's governance
   * outranks a caller knob. Absent policy = tuning/default, so host
   * behaviour is unchanged until a product opts in.
   */
  readonly policy?: { readonly dataRetentionDays?: number };
  /**
   * Project this view is bound to (backlog #7). One path segment inside the
   * tenant's own `layout.projectsRoot` (`<root>/projects/<project>`), so the
   * optional project axis can never become a cross-tenant dimension. Absent →
   * the memory tool's `target: "project"` stays inert and the policy block omits
   * the project target. An invalid slug throws at open time
   * (`SCOPED_PROJECT_SLUG_INVALID`) instead of silently binding nothing.
   */
  readonly project?: string;
  /** Inject the memory policy prompt on `before_agent_start`. Default: true. */
  readonly injectPrompt?: boolean;
  /**
   * Per-turn automatic retrieval (v0.7 slice): on relevant user turns, query
   * this scope's FTS5 mirror and inject a bounded `<retrieved-memory>` block.
   * Default: true. Disable for hosts that own per-turn context entirely.
   */
  readonly autoRetrieve?: boolean;
  /** Token/query budgets for automatic retrieval. Requests may only tighten. */
  readonly retrievalBudget?: RetrievalBudget;
  /** Max characters of shared profile injected into the prompt. Default: 1200. */
  readonly profilePromptChars?: number;
  /**
   * Host-injected background LLM completion. When present, auto-consolidation
   * is mounted; when absent, the tenant still reads/writes/searches normally.
   */
  readonly complete?: MemoryCompletion;
  /**
   * Read-only view of this scope's saved sessions (SESSION-BACKFILL-DESIGN.md).
   * Optional: absent → no cross-session backfill, current-session indexing
   * continues unchanged. No import from the host protocol — structural shim.
   */
  readonly history?: MemoryHistoryPort;
  /**
   * Pre-built telemetry from the provider boundary. When omitted the entry
   * creates its own, so direct `openScopedHermesMemory` users get metrics too.
   */
  readonly telemetry?: ScopedTelemetry;
  /** Defensive provider-side limits for the injected completion. */
  readonly completionLimits?: CompletionLimits;
}

export interface EraseOptions {
  /**
   * Also erase the cross-scope profile (`sharedRoot`).
   *
   * Off by default on purpose: erasing one qualification must not delete the
   * user's identity. Account deletion is the caller's explicit second call.
   */
  readonly includeShared?: boolean;
}

export interface ScopedHermesHandle {
  readonly roots: ScopedRoots;
  readonly layout: ScopedLayout;
  readonly config: MemoryConfig;
  /**
   * The store the tool writes through: `target: "user"` goes to the profile,
   * everything else to the scope. Exposed for hosts that build their own reads.
   */
  readonly store: MemoryStore;
  /** Project this view is bound to, or null when the host injected none. */
  readonly project: string | null;
  /** This view's project store (`<projectsRoot>/<project>`), or null. */
  readonly projectStore: MemoryStore | null;
  /** The cross-scope profile store, or null in a scope-only tenant. */
  readonly profileStore: MemoryStore | null;
  /** Tenant-scoped procedural skill store (same root as `layout.skillsDir`). */
  readonly skillStore: SkillStore;
  /** Resolves once the initial disk load has completed; never rejects unhandled. */
  readonly ready: Promise<void>;
  /** Bounded observation window for this tenant. Never throws into callers. */
  readonly telemetry: ScopedTelemetry;
  /** Current aggregate metrics (success/P95/cost/tool failures). */
  metrics(): ScopedMetricsSnapshot;
  /** The memory policy section, for a host that assembles the prompt itself. */
  promptSection(): Promise<string>;
  /** Attach tools and hooks to a pi instance. Safe to call once per handle. */
  mount(pi: ExtensionAPI): void;
  /**
   * One bounded compaction of the tenant's memory + failure stores (backlog
   * #12). Skipped when no completion was injected; deferred when a background
   * review/flush/correction holds the shared gate. Design: MEMORY-COMPACT-DESIGN.md.
   */
  compact(): Promise<ScopedCompactionResult>;
  /**
   * One-shot FULL reindex of the tenant's session mirror from the host
   * history port (backlog #18, SESSION-REINDEX-DESIGN.md). Rejects when
   * session_search is off or no history port was injected; serialized
   * against the open-time pass via the per-tenant gate; honors
   * config.sessionRetentionDays at call time — a session touched within the
   * window becomes retrievable again (re-added), never a past-window one (R2).
   */
  reindexSessions(): Promise<SessionBackfillStats>;
  /**
   * List this tenant's procedural skills (backlog #11's rpc equivalent —
   * `/memory-skills` is a command with no consumer; the capability ships as this
   * handle method). Scope-filtered
   * to this tenant root; no project axis yet (backlog #7).
   */
  listSkills(): Promise<readonly SkillIndex[]>;
  /** Erase this scope; optionally the user's shared profile too. */
  erase(options?: EraseOptions): Promise<void>;
  /** Release the root claim and pinned connections. */
  dispose(): Promise<void>;
}

/**
 * Tenant pool (TENANT-POOL-DESIGN.md §2.1): one shared TenantCore per scope
 * root (stores, mirror DB, both gates — the invariant-bearing state), any
 * number of live view handles. Each view owns `mounted`, `currentSessionId`
 * and its pi registrations; `dispose()` releases a reference and only the
 * last one closes the core. This replaced `claimedRoots`, whose one-handle-
 * per-root rejection matched no host model (agent-chat opens per run) while
 * still missing cross-process handles — the E3 lost-update repro shows the
 * shared core, not parallel handles, is what keeps cursor writes sane.
 */
/**
 * Validate the host-injected project slug (backlog #7).
 *
 * A slug is exactly one path segment — no separators, no `.`/`..`, no
 * drive-qualified path — so `path.join(projectsRoot, slug)` can never leave the
 * tenant's project root. Validation is purely syntactic and runs *before*
 * anything is acquired: a rejected value must not leak a tenant core (that would
 * keep the root claimed and its database open). Silently ignoring a bad slug is
 * worse still — `target: "project"` would stay inert while `promptSection()`
 * advertised it, the exact contradiction backlog #14 closed.
 */
function normalizeProjectSlug(project: string | undefined): string | null {
  if (project === undefined) return null;
  const slug = project.trim();
  if (slug.length === 0) return null;
  if (slug === "." || slug === ".." || /[\\/]/.test(slug) || /^[A-Za-z]:/.test(slug)) {
    throw new Error(
      `SCOPED_PROJECT_SLUG_INVALID: expected one path segment, got ${JSON.stringify(project)}`,
    );
  }
  return slug;
}

export function openScopedHermesMemory(options: ScopedHermesOptions): ScopedHermesHandle {
  return openWithRoots(options, resolveScopedRoots(options));
}

function openWithRoots(options: ScopedHermesOptions, roots: ScopedRoots): ScopedHermesHandle {
  // Before `acquireTenantCore`: a throw past that point would leave the root
  // claimed and its SQLite handle open (see normalizeProjectSlug).
  const project = normalizeProjectSlug(options.project);
  const core = acquireTenantCore(options, roots);
  const { layout, config, store, profileStore, standingStore, skillStore, dbManager, ready, backgroundGate, backfillGate } = core;

  // Project axis (backlog #7): a host-injected slug binds this view to its own
  // directory under `layout.projectsRoot`, which sits *inside* the tenant root —
  // the axis is optional, never cross-tenant. The project store gets no SQLite
  // mirror of its own: project detection is the host's job here, and the
  // tenant's single `dbManager` stays the only index (upstream's memory_add
  // mirrors project writes through the same dbManager when one is passed).
  const projectStore =
    project === null
      ? null
      : new MemoryStore({
          ...config,
          // Upstream `src/index.ts:225` builds project stores on
          // `projectCharLimit`, not `memoryCharLimit` (both default to 5000).
          memoryCharLimit: config.projectCharLimit,
          memoryDir: path.join(layout.projectsRoot, project),
        });
  // `MemoryStore.saveToDisk` writes its temp file *inside* `memoryDir`
  // (`memory-store.ts:997`), so the directory must exist before the first write.
  // Upstream creates the project directory on first bind (`src/project.ts`
  // `bindProjectFromCwd`); here the host names the project up front, so the
  // tenant creates its folder at open instead of failing the first `add`.
  if (project !== null) mkdirSync(path.join(layout.projectsRoot, project), { recursive: true });
  projectStore?.setRepairHint(SCOPED_PROJECT_REPAIR_HINT);
  // A Markdown mutation under `<projectsRoot>/<slug>/` opens its own lock DB one
  // directory above the file (`markdown-mutation-lock.ts:14-15`) — i.e. at
  // `<projectsRoot>/.pi-hermes-locks.sqlite`, which the tenant core does not own.
  // The handle has to be dropped before the tenant root can be removed on
  // Windows, so keep the path here and close it at the end of this view's life.
  const projectLockPath =
    project === null ? null : path.join(layout.projectsRoot, ".pi-hermes-locks.sqlite");

  // Per-view by contract, not by accident: the provider hands each open its
  // own trace-bearing telemetry, and the completion callback is a per-session
  // capability — review/flush/correction closures mount it per view below.
  const telemetry = options.telemetry ?? createScopedTelemetry();
  const complete = guardCompletion(options.complete, {
    ...options.completionLimits,
    telemetry,
  });
  const tuning = options.tuning;
  // session_search (SESSION-SEARCH-DESIGN.md §4.1): Chain-B additive — no
  // MemoryConfig counterpart, read straight off tuning at the mount site.
  // Default on; the only off path is an explicit `false` from a direct user
  // (the agent-chat host never passes tuning).
  const sessionSearchEnabled = tuning?.sessionSearch !== false;
  // Procedural skills (backlog #1/#2, SKILLS-WIRING-DESIGN.md): upstream gates
  // the tool + prompt on config.skillsEnabled (src/index.ts:344,
  // prompt-context.ts:19). One value here feeds both the mount and the
  // hasSkills declaration below, so prompt and mount can never diverge (same
  // shape as sessionSearchEnabled). Default on; only an explicit `false` off.
  const skillsEnabled = config.skillsEnabled !== false;

  let disposed = false;
  let mounted = false;
  // §2.1 R1: the live-session slot is view state; the core-level open-time
  // backfill (armed once, below) reads the FIRST arming view's slot.
  let currentSessionId: string | null = null;
  const dbClosed = (): boolean => core.dbClosed;

  // Loaded lazily on first render and memoised: loading at open() would miss
  // pins a host writes between open() and prompt assembly; reloading per turn
  // would cost an fs read every turn. Mid-session edits take effect at the next
  // open() (P5 §8 R5, matching upstream's once-per-session_start load).
  // Per-view memo over the core's shared standingStore instance.
  let standingLoad: Promise<void> | null = null;
  const ensureStanding = (): Promise<void> => {
    if (standingStore === null) return Promise.resolve();
    standingLoad ??= standingStore.load().catch((error: unknown) => {
      // An unreadable pins file must never fail prompt assembly (the session
      // would not open at all). Same best-effort shape as `ready` above.
      queueMicrotask(() => {
        console.error("[scoped-hermes] standing instructions load failed:", error);
      });
    });
    return standingLoad;
  };

  // Host history port (SESSION-BACKFILL-DESIGN.md): lazy, bounded, best-effort.
  // Pooling (TENANT-POOL-DESIGN.md §2.1 R1): the open-time pass belongs to the
  // tenant, not to each view — it arms once, on the first open that carries a
  // history port, and reads THAT view's currentSessionId slot. A second view
  // opening the same tenant neither re-seeds nor re-arms the kickoff.
  if (sessionSearchEnabled && options.history && !core.backfillArmed) {
    core.backfillArmed = true;
    // #4 retention (P6 design): prune BEFORE backfill starts. Both await `ready`;
    // prune's body is synchronous, so it completes before backfill's first
    // `await history.list()`. Default sessionRetentionDays = 0 → no task at all.
    if ((config.sessionRetentionDays ?? 0) > 0) {
      void runScopedSessionRetention(dbManager, config.sessionRetentionDays!, ready, dbClosed);
    }
    void startScopedHistoryBackfill(
      dbManager, options.history, ready,
      () => currentSessionId, dbClosed, backfillGate,
      // Same guard the manual pass honors (upstream indexChangedSessions
      // precedent): a fresh cursor must not index past-window sessions.
      retentionCutoffMs(config.sessionRetentionDays ?? 0),
    );
  }

  const profileSection = (): string => {
    if (profileStore === null) return "";
    const limit = options.profilePromptChars ?? 1200;
    const entries = profileStore.getUserEntries();
    if (entries.length === 0) return "";

    // Capped and counted: a silently truncated profile looks complete to the
    // model, and it will answer as if the tail does not exist.
    const shown: string[] = [];
    let used = 0;
    for (const entry of entries) {
      if (used + entry.length > limit) break;
      shown.push(entry);
      used += entry.length;
    }
    const hidden = entries.length - shown.length;
    const more = hidden > 0 ? `\n- (${hidden} more profile entries not shown)` : "";
    return `<user-profile scope="shared-across-scopes">\n${shown.map((entry) => `- ${entry}`).join("\n")}${more}\n</user-profile>`;
  };

  const promptSection = async (): Promise<string> => {
    await ready;
    await ensureStanding();
    const policy = buildScopedMemoryPolicy({
      // A flag may only be true when the matching tool is actually mounted in
      // mount() below — a prompt that promises an absent tool wastes model turns.
      hasSearch: true,
      // A flag may only be true when the handler is actually mounted. Retrieval
      // is skipped when the host owns the whole prompt (injectPrompt:false) —
      // claiming it then would promise a block that is never injected.
      hasAutoRetrieval: options.autoRetrieve !== false && options.injectPrompt !== false,
      hasSessionSearch: sessionSearchEnabled,
      // Only true when the tool is really mounted — same rule as the flags above.
      hasSkills: skillsEnabled,
      // Same rule as the flags above: true only when this view actually carries a
      // project store, which is now the host's `project` option (backlog #7).
      hasProjectStore: projectStore !== null,
      hasSharedProfile: profileStore !== null,
    });
    // Order matches upstream (prompt-context.ts:65-70): policy, profile, then
    // the user's own directives last, so they read as the operative instruction
    // rather than recalled context. An empty STANDING.md filters out entirely
    // (standing-instructions.ts:156-158), so an unchanged tenant's text is
    // byte-identical.
    return [policy, profileSection(), standingStore?.formatForSystemPrompt() ?? ""]
      .filter(Boolean)
      .join("\n\n");
  };

  // ── Shared maintenance definitions (#12 / #18) ───────────────────────────
  // The handle methods and the command ports registered in `mount()` call
  // THESE closures, so an interactive surface and a host surface cannot
  // disagree about the target list, the background gate or the retention
  // cutoff. Two implementations of one pass is the drift this factoring exists
  // to prevent.
  //
  // `project` is a real pass when this view bound a project store: upstream
  // consolidates a bound project store too (`src/index.ts:469-475` gives it a
  // consolidator), and the ported command advertises what it will run.
  const compactPasses = (): CompactionPass[] => [
    { target: "memory", store },
    { target: "failure", store },
    ...(projectStore !== null ? [{ target: "project" as const, store: projectStore }] : []),
  ];
  // Policy-only overflow-episode sweep (TASKS #28, OVERFLOW-SWEEP-DESIGN.md):
  // fired fire-and-forget from session_start, serialized on the shared
  // backgroundGate so review/flush/correction/compact never overlap it and
  // erase() drains it. Scope targets core.scopeStore directly (layered facade
  // leaves runOverflowSweep unrouted); project is this view's own store.
  const runOverflowSweep = complete === undefined ? null : createOverflowEpisodeSweep({
    scopeStore: core.scopeStore,
    projectStore,
    ready,
    gate: backgroundGate,
    isDisposed: dbClosed,
  });
  const runCompaction = async (
    onStart?: (target: CompactionTarget) => void,
  ): Promise<ScopedCompactionResult> => {
    // Legal before mount(): `ready` first, because capacityUsage reads the
    // in-memory entries and a tenant that has not loaded would falsely
    // measure as an empty, healthy store (MEMORY-COMPACT-DESIGN.md §2.3).
    await ready;
    // The core's `ready` loads scope + profile only; the project store is
    // created at open and upstream loads it lazily before tool use
    // (`src/index.ts:246`). Without this read an over-cap project store would
    // measure as 0 chars and the project pass would report a false no-op.
    // A load failure rejects the pass instead of silently no-oping.
    if (projectStore !== null) await projectStore.loadFromDisk();
    return runScopedCompaction({
      ...(complete !== undefined ? { complete } : {}),
      gate: backgroundGate,
      store,
      passes: compactPasses(),
      isDisposed: dbClosed,
      ...(onStart ? { onStart } : {}),
    });
  };
  const runSessionReindex = async (): Promise<SessionBackfillStats> => {
    // Backlog #18 (SESSION-REINDEX-DESIGN.md §2.2). Guard order mirrors the
    // kickoff's arming condition above: session_search off or no history
    // port = nothing to reindex — reject with a stable message rather than
    // claiming an empty pass (test 6). `ready` first so the mirror exists,
    // then chain behind any in-flight open pass via the shared gate (R3).
    const history = options.history;
    if (!sessionSearchEnabled) throw new Error("SCOPED_REINDEX_NO_SESSION_SEARCH: session search is disabled for this tenant");
    if (!history) throw new Error("SCOPED_REINDEX_NO_HISTORY_PORT: host injected no history port to reindex from");
    await ready;
    // Retention cutoff computed at CALL time, not mount time (record §2.2):
    // a tenant reconfigured between opens prunes/reindexes against the
    // window in force now. 0 = retention off = no guard (all listed reindexed).
    const cutoff = retentionCutoffMs(config.sessionRetentionDays ?? 0);
    return reindexScopedHistory(
      dbManager,
      history,
      () => currentSessionId,
      cutoff,
      backfillGate,
      dbClosed,
    );
  };

  return {
    roots,
    layout,
    config,
    store,
    project,
    projectStore,
    profileStore,
    skillStore,
    ready,
    telemetry,
    metrics: () => telemetry.snapshot(),
    promptSection,
    mount(pi: ExtensionAPI) {
      if (mounted) {
        throw new Error("SCOPED_HANDLE_ALREADY_MOUNTED: one pi instance per tenant handle");
      }
      mounted = true;

      pi.on("session_start", async () => {
        await ready;
        // Upstream fires runOverflowSweep fire-and-forget at the lifecycle
        // boundary (`src/index.ts:340-342`), never blocking the first prompt.
        if (runOverflowSweep !== null) void runOverflowSweep().catch(() => {});
      });

      if (options.injectPrompt !== false) {
        pi.on("before_agent_start", async (event) => {
          const section = await promptSection();
          if (!section) return;

          // Same mechanism branch as src/index.ts: 0.86+ re-renders from the
          // option clone (appendSystemPrompt keeps named sections), older
          // runners only honour a returned `systemPrompt`.
          const promptOptions = event.systemPromptOptions;
          if (promptOptions && "sections" in promptOptions) {
            // A host with selfInjects:false already rendered the section. Strip
            // our own blocks first so the single surviving copy is the fresh
            // one — a stale profile copy can diverge after a mid-session fix.
            promptOptions.appendSystemPrompt = replaceOwnedBlocks(
              String(promptOptions.appendSystemPrompt ?? ""),
              section,
            );
            return;
          }
          // 0.80.x–0.85.x: the returned string is the whole prompt, so the
          // strip runs over the assembled text rather than over an append slot.
          return { systemPrompt: replaceOwnedBlocks(event.systemPrompt, section) };
        });
      }

      // Project axis (backlog #7): when the host injected a project slug, both
      // refs resolve to this view's project store, which lives under
      // `layout.projectsRoot` inside the tenant root — optional, never
      // cross-tenant. Without a slug they stay null and the tool keeps answering
      // "Project memory is not available (no project detected)"; `promptSection()`
      // derives `hasProjectStore` from the same binding, so prompt and mount
      // cannot disagree. Passing the dbManager is what mirrors writes into this
      // tenant's FTS5 index; without it the search tool is mounted but would
      // never see new memories.
      // The tool proxy observes execute() outcomes at the provider boundary —
      // upstream tool files stay untouched, so an upstream merge costs nothing.
      //
      // `syncHints` (backlog #16): upstream's three mirror-drift warnings end
      // with "Run /memory-sync-markdown", a command this entry deliberately does
      // not register (its handler scans an `AGENT_ROOT` layout that has no
      // tenant equivalent). Telling a tenant's user to run it is a phantom
      // instruction, so the wording is replaced with what is actually true here:
      // the Markdown write landed, the mirror may lag, and no repair command
      // exists on this surface. Open-time reconciliation does NOT repair drift
      // that leaves the row count unchanged (`sqlite-memory-store.ts:528-544`
      // skips on hash + count), so the text must not promise that reopening
      // fixes it either.
      const observedPi = instrumentToolRegistration(pi, telemetry);
      registerMemoryTool(
        observedPi,
        store,
        () => projectStore,
        dbManager,
        () => project,
        undefined,
        SCOPED_SYNC_HINTS,
      );
      registerMemorySearchTool(observedPi, dbManager, { usageTrackingEnabled: config.usageHitTrackingEnabled });
      // Procedural skills (backlog #1/#2): upstream's registerSkillTool is
      // import-safe since the store's AGENT_ROOT became lazy; all dirs are
      // injected from layout, so no host-global skill path is touched.
      // Gated by config.skillsEnabled exactly as upstream gates index.ts:344;
      // the same value drives hasSkills in promptSection() above.
      if (skillsEnabled) registerSkillTool(observedPi, skillStore);

      // Skill discovery (backlog #2 discovery half): Pi's runtime fires
      // `resources_discover` on every session start/reload
      // (agent-session.js:1667) regardless of host code, so this handler
      // reaches a scoped tenant exactly the way it reaches upstream. Announce
      // this tenant's own skills root to Pi's resource loader.
      //
      // Upstream's resolveProjectSkillDiscovery (index.ts:65-80) is NOT reused:
      // it reads projectsMemoryDir + the global skills dir (both host-removed
      // axes), and sets project context (#7 stays 不做). The tenant has exactly
      // one root, layout.skillsDir. The migration half (migrateLegacySkills at
      // index.ts:303 + ensureDiscoveredRoots at :304) stays 不做 — redundant (F3):
      // all dirs are injected (tenant-core.ts:147-154), the write path self-creates
      // its dirs, and scoped create already writes <slug>/SKILL.md. Skip
      // registration entirely when disabled so the runtime's hasHandlers
      // short-circuit (agent-session.js:1670) still applies.
      if (skillsEnabled) {
        pi.on("resources_discover", async () => ({ skillPaths: [layout.skillsDir] }));
      }

      // A host declines the command surface by withholding the method: an
      // ExtensionAPI that omits `registerCommand` (a wrapper that strips it,
      // or a minimal in-process harness) gets the tenant mounted without
      // commands instead of a throw. This is the host's half of the split —
      // the fork never decides whether a product exposes "/" input.
      const canRegisterCommands =
        typeof (pi as { registerCommand?: unknown }).registerCommand === "function";

      // ── Upstream §9: user-facing commands, ported ──────────────────────────
      // Faithful to src/index.ts:399-407 — same registrations, same pi handle
      // (`memoryPi` upstream = our `observedPi`), same argument shape, with the
      // project refs bound to this view's binding (backlog #7) instead of null.
      //
      // The original scoped entry skipped these on the claim that commands are
      // a "TUI-only surface the host does not run". That was never true: the
      // registration is mode-independent (pi loader.js:191), `prompt()` hands a
      // leading "/" to the handler (agent-session.js:715), and `ctx.ui.notify`
      // reaches a web host (agent-chat: SSE `ui_notify` → CUSTOM `notify` →
      // toast). Omitting a path upstream runs is a divergence, not a saving.
      //
      // One is still NOT registered:
      //   /memory-sync-markdown   readdirSync(agentRoot) (sync-markdown-memories.ts:52-72)
      //                           — scans an AGENT_ROOT legacy layout
      //
      // The two maintenance commands left that list with backlog #12/#18. The
      // judgement that closed them ("a command form has no consumer") was wrong
      // on upstream's own evidence (AGENTS.md §"a registerCommand handler is
      // not a forced constraint"); what is real is the transport:
      //   /memory-consolidate     upstream's handler needs ctx.model /
      //                           ctx.modelRegistry + execChildPrompt
      //                           (auto-consolidate.ts:321-450) — unusable
      //                           in-tenant, so the port calls the injected
      //                           `complete` through `runScopedCompaction`.
      //   /memory-index-sessions  upstream scans SESSIONS_DIR under AGENT_ROOT
      //                           and opens a second DB beside it
      //                           (index-sessions.ts:14,45-51); the port walks
      //                           the injected history port into this tenant's
      //                           mirror — the same pass as reindexSessions().
      // Both are capability-gated: no injection, no advertised command.
      if (canRegisterCommands) {
        registerInsightsCommand(observedPi, store, () => projectStore, () => project, dbManager);
        registerSkillsCommand(pi, skillStore);
        registerInterviewCommand(observedPi, store);
        // `/memory-switch-project` (backlog #14): upstream's listing with the
        // project root injected and `process.cwd()` replaced by the binding.
        registerSwitchProjectCommand(pi, { projectsRoot: layout.projectsRoot, project });
        // The guide must not advertise the two commands this block does not
        // register, nor the machine-wide paths/mode a tenant lacks — see
        // SCOPED_LEARN_OVERRIDES above. A bound project also un-drops the
        // "Targets" row, because `target: "project"` really works then.
        registerLearnMemoryCommand(pi, scopedLearnOverrides(projectStore !== null));
        registerPreviewContextCommand(observedPi, store, () => projectStore, () => project, config, standingStore);
        if (standingStore) registerStandingPinCommand(pi, standingStore);
        // #12 / #18 (src/scoped/maintenance-commands.ts): the command form is
        // upstream's, the transport is this adapter's. Registered
        // unconditionally like upstream (index.ts:399-407): a tenant opened
        // without `complete` or without a history port still HAS the command,
        // and invoking it reports which capability is missing instead of
        // "unknown command" — the guide's command rows stay true either way.
        registerConsolidateCommand(pi, { targets: compactPasses().map((pass) => pass.target), compact: runCompaction });
        registerIndexSessionsCommand(pi, {
          reindexSessions: runSessionReindex,
          totals: () => getSessionStats(dbManager),
        });
      }
      // session_search + live indexing of the current session
      // (SESSION-SEARCH-DESIGN.md §4.2): the tool registers through the
      // metrics Proxy like the others; the index listeners attach to the raw
      // `pi` because they are handlers, not tool registrations. Gated by the
      // Chain-B flag above — hasSessionSearch in promptSection() reads the
      // same value, so prompt and mount can never diverge.
      if (sessionSearchEnabled) {
        mountScopedSessionSearch(observedPi, dbManager);
        attachScopedSessionIndex(pi, dbManager, ready, (id) => { currentSessionId = id; });
      }

      // Per-turn automatic retrieval is opt-out, not opt-in: it is the host-side
      // value of the v0.7 slice. It follows injectPrompt (a host that owns the
      // prompt entirely owns per-turn context too) and mounts after `ready` so
      // a first-turn query sees the seeded FTS mirror.
      if (options.autoRetrieve !== false) {
        attachRetrieval(pi, dbManager, {
          injectPrompt: options.injectPrompt,
          ready,
          ...(options.retrievalBudget ?? {}),
        });
      }

      // Auto-consolidation is opt-in by capability: only mount it when the host
      // injected a completion callback. The layered store routes this to the
      // scope store, which owns memory/failure (the profile is capped small and
      // never consolidated, by design — see layered-store.ts).
      if (complete !== undefined) {
        // TENANT-POOL-DESIGN.md §2.1/§4 R3: the overflow consolidator binds
        // the SHARED store, so it registers once per tenant — first opener
        // wins, later views keep their own review/flush/correction closures
        // (those capture `complete` per view and never touch the store slot).
        // Switching the overflow model mid-tenant would be the drift the
        // config-freeze rule (R2) exists to prevent.
        if (core.consolidatorViews === 0) {
          core.consolidatorViews++;
          store.setConsolidator((target, signal) =>
            consolidateViaCompletion(store, { target, complete, signal }),
          );
        } else {
          telemetry.record({
            operation: "open",
            name: "consolidator-not-rebound",
            startedAt: Date.now(),
            durationMs: 0,
            ok: true,
          });
        }
        // Project store is per-view (unlike core.scopeStore), so its
        // consolidator binds per view with this view's `complete` — outside
        // the consolidatorViews once-per-tenant guard. toolTarget mapping is
        // verbatim upstream `src/index.ts:471-473`.
        projectStore?.setConsolidator((target, signal) =>
          consolidateViaCompletion(projectStore, {
            target,
            toolTarget: target === "memory" ? "project" : target,
            complete,
            signal,
          }),
        );
        // Background review (turn-triggered) and flush (shutdown), using the
        // same injected completion. Off when no capability was injected.
        // Correction detection shares the gate with them: all three can fire
        // around turn_end, and only one may apply memory operations at a time.
        // The gate instance lives in openWithRoots so compact() shares it too.
        setupScopedReviewFlush(pi, {
          store,
          complete,
          gate: backgroundGate,
          // Chain A: thresholds travel inside `config`.
          config,
          // Chain B: additive knobs have no config counterpart; passing them any
          // other way silently drops them (P4-TUNING-DESIGN.md §4.2.1).
          nudgeMode: tuning?.nudgeMode,
          minUserTurnsBeforeReview: tuning?.minUserTurnsBeforeReview,
        });
        setupScopedCorrectionDetector(pi, { store, complete, config, gate: backgroundGate });
      }
    },
    async compact() {
      // Same closure the `/memory-consolidate` port runs (see `runCompaction`).
      return runCompaction();
    },
    async reindexSessions() {
      // Same closure the `/memory-index-sessions` port runs (`runSessionReindex`).
      return runSessionReindex();
    },
    async listSkills() {
      await ready;
      return skillStore.loadIndex("global");
    },
    async erase(eraseOptions?: EraseOptions) {
      // Erasure is a provider-level operation, so its metric belongs here (not
      // in the provider descriptor) — direct entry users get the same signal.
      return telemetry.measure("erase", undefined, async () => {
        // Pool semantics (§2.3): the tenant drains to exclusive access, every
        // view's mirror writes fail from here on, and this core is removed
        // from the pool — a later open builds a fresh tenant on the recreated
        // directory. Other views' dispose() sees a non-live core and no-ops.
        disposed = true;
        if (projectLockPath !== null) AtomicLockCoordinator.shared(projectLockPath).closeHandle();
        await eraseTenantCore(core, eraseOptions?.includeShared === true);
      });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      // Refcount release: resources close only when the LAST view lets go,
      // preserving the Windows rm-after-dispose contract at the true last
      // close (same release order as the pre-pool single-handle dispose).
      const lastView = await releaseTenantView(core);
      // The project store's lock DB belongs to no tenant core: it lives at
      // `<projectsRoot>/.pi-hermes-locks.sqlite` and outlives a single view, so
      // it is released only when the last view of this root goes away.
      if (lastView && projectLockPath !== null) {
        AtomicLockCoordinator.shared(projectLockPath).closeHandle();
      }
    },
  };
}

export function createScopedHermesMemory(options: ScopedHermesOptions): (pi: ExtensionAPI) => ScopedHermesHandle;

/**
 * Immediate-mount form: build the tenant and wire it to `pi` in one call.
 *
 * Both forms exist because hosts differ in *when* they know the tenant. A host
 * that registers factories up front needs the curried form; a host that mounts
 * imperatively needs this one. Validation runs in both cases before anything is
 * written, so a wiring mistake fails at startup rather than on the first message.
 */
export function createScopedHermesMemory(pi: ExtensionAPI, options: ScopedHermesOptions): ScopedHermesHandle;

export function createScopedHermesMemory(
  piOrOptions: ExtensionAPI | ScopedHermesOptions,
  maybeOptions?: ScopedHermesOptions,
): ScopedHermesHandle | ((pi: ExtensionAPI) => ScopedHermesHandle) {
  if (maybeOptions === undefined) {
    const options = piOrOptions as ScopedHermesOptions;
    // Validate at factory creation, not at mount: a host that wires a bad root
    // should fail while it is wiring, not on the first user message.
    const roots = resolveScopedRoots(options);
    return (pi: ExtensionAPI) => {
      const handle = openWithRoots(options, roots);
      handle.mount(pi);
      return handle;
    };
  }
  const handle = openWithRoots(maybeOptions, resolveScopedRoots(maybeOptions));
  handle.mount(piOrOptions as ExtensionAPI);
  return handle;
}
