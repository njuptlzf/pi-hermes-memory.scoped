/**
 * Tenant lifecycle core — shared engine state behind pooled session views.
 *
 * Design: docs/fork/TENANT-POOL-DESIGN.md (§2.1 split, §2.3 erase drain,
 * origin repro scripts/experiments/repro-dual-handle.ts). The scoped entry
 * used to hold exactly one live handle per tenant root (`claimedRoots`), which
 * matched nothing in the host's model: agent-chat opens a provider session per
 * chat run, so a second concurrent session on the same (user, qual) died on
 * `SCOPED_ROOT_IN_USE`, and where two handles *did* coexist (cross-process)
 * the whole-blob cursor writeback lost updates deterministically.
 *
 * This module owns the tenant-shaped state — stores, the FTS5 mirror, both
 * gates, the disk-load `ready`, the lock handles, the telemetry window — with
 * a refcount over live views. `entry.ts` keeps the session-shaped half:
 * `mounted`, `currentSessionId`, pi registrations, per-view ports. The split
 * line is not stylistic: one live cursor writer and one gate pair per tenant
 * is the invariant every gate in this fork was built to assume, and pooling
 * at this layer is what makes it hold again under concurrent sessions.
 *
 * Fork-owned file; imports upstream (`../store/*`) as-is — no upstream file
 * changes (TENANT-POOL-DESIGN.md §1 fact 6).
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defaultMemoryConfig } from "../config.js";
import { AtomicLockCoordinator } from "../store/atomic-lock-coordinator.js";
import { DATABASE_CLOSED_MESSAGE, DatabaseManager } from "../store/db.js";
import { MemoryStore } from "../store/memory-store.js";
import { StandingInstructions } from "../store/standing-instructions.js";
import {
  reconcileMarkdownFailureScopes,
  reconcileMarkdownMemoryScope,
} from "../store/sqlite-memory-store.js";
import type { MemoryConfig } from "../types.js";
import { SkillStore } from "../store/skill-store.js";
import { createScopedBackfillGate, type ScopedBackfillGate } from "./backfill-gate.js";
import { createBackgroundGate, type BackgroundGate } from "./background-gate.js";
import type { ScopedHermesOptions } from "./entry.js";
import { createLayeredStore } from "./layered-store.js";
import { scopedLayout, type ScopedLayout, type ScopedRoots } from "./roots.js";

export type TenantCoreState = "live" | "erasing" | "closed";

/**
 * Everything tenant-shaped for one scope root: created by the first open,
 * shared by every later view, torn down by the last release (or erased).
 */
export interface TenantCore {
  readonly roots: ScopedRoots;
  readonly layout: ScopedLayout;
  /** Frozen at first open (TENANT-POOL-DESIGN.md §2.1 R2). */
  readonly config: MemoryConfig;
  readonly scopeStore: MemoryStore;
  readonly profileStore: MemoryStore | null;
  readonly store: MemoryStore;
  readonly standingStore: StandingInstructions | null;
  /** Per-tenant procedural skills (backlog #1/#2). Core-level: one root, one store, shared by views. */
  readonly skillStore: SkillStore;
  readonly dbManager: DatabaseManager;
  readonly dbLockPath: string;
  /** Resolves once the initial disk load + mirror seed completed. */
  readonly ready: Promise<void>;
  readonly backgroundGate: BackgroundGate;
  readonly backfillGate: ScopedBackfillGate;
  /** True after the last view released or erase began: writes must fail. */
  dbClosed: boolean;
  state: TenantCoreState;
  refcount: number;
  /** Views that registered the overflow consolidator (first-wins, R3). */
  consolidatorViews: number;
  /** True once some view with a history port armed the open-time pass (§2.1 R1). */
  backfillArmed: boolean;
}

/**
 * Live tenant cores by canonical memoryDir. Replaces `claimedRoots` — the
 * in-process Set whose "reject the second handle" policy the pool supersedes.
 * The reject was correct about one thing: uncoordinated dual handles are
 * exactly the E3 hazard, which is why the core is SHARED rather than the
 * handles tolerated side by side.
 */
const tenantCores = new Map<string, TenantCore>();

/** Lock DB handle release; path mirrors markdown-mutation-lock.ts:14. */
function releaseLock(root: string): void {
  AtomicLockCoordinator.shared(path.join(root, ".pi-hermes-locks.sqlite")).closeHandle();
}

/**
 * Fold the FIRST opener's options into the tenant config (Chain A). Kept
 * verbatim from the pre-pool openWithRoots body — a tenant has one config, and
 * a second opener with a different policy is documented drift, not reconciled
 * (§2.1 R2; the agent-chat host derives both from one product config).
 */
function foldConfig(options: ScopedHermesOptions, layout: ScopedLayout): MemoryConfig {
  const tuning = options.tuning;
  const retentionDays = options.policy?.dataRetentionDays ?? tuning?.retentionDays;
  return {
    ...defaultMemoryConfig(),
    ...options.config,
    ...(tuning?.reviewEveryTurns !== undefined ? { nudgeInterval: tuning.reviewEveryTurns } : {}),
    ...(tuning?.nudgeToolCalls !== undefined ? { nudgeToolCalls: tuning.nudgeToolCalls } : {}),
    ...(tuning?.recentMessages !== undefined ? { reviewRecentMessages: tuning.recentMessages } : {}),
    ...(tuning?.reviewEnabled !== undefined ? { reviewEnabled: tuning.reviewEnabled } : {}),
    ...(tuning?.standingInstructions !== undefined
      ? { standingInstructionsEnabled: tuning.standingInstructions } : {}),
    ...(retentionDays !== undefined ? { sessionRetentionDays: retentionDays } : {}),
    // The injected root wins over any `memoryDir` in `options.config`: allowing
    // both would let a caller misconfigure one tenant into another's directory.
    memoryDir: layout.memoryDir,
  };
}

function createTenantCore(options: ScopedHermesOptions, roots: ScopedRoots): TenantCore {
  const layout = scopedLayout(roots);
  const config = foldConfig(options, layout);

  const scopeStore = new MemoryStore(config);
  const profileStore = layout.profileDir === null
    ? null
    : new MemoryStore({ ...config, memoryDir: layout.profileDir });
  // Upstream's default tail names /memory-sync-markdown, which this entry never
  // registers (backlog #16 family: teaching a command that does not exist). Same
  // wording family as SCOPED_SYNC_HINTS in entry.ts — this deployment has no
  // mirror-repair command, so the hint must not point at one.
  for (const repairStore of [scopeStore, profileStore]) {
    repairStore?.setRepairHint(
      "If you edited the file manually, re-run the memory tool once the file is stable; this deployment exposes no mirror-repair command.",
    );
  }
  const store = profileStore === null
    ? scopeStore
    : createLayeredStore({ scopeStore, profileStore });

  // P5 #8: user-pinned directives, read-only from the agent's side. The store
  // lives on the core; the lazy load memoisation (per first render) lives in
  // entry.ts and shares this instance across views.
  const standingStore = config.standingInstructionsEnabled === false
    ? null
    : new StandingInstructions(layout.standingFile);

  // Procedural skills: every option is host-computed (layout.skillsDir), so the
  // upstream store's lazy resolveAgentRoot() fallback is never reached — the
  // scoped boundary never reads process.env / os.homedir(). Skills stay
  // tenant-level: `projectSkillsDir`/`projectName` need a project *filesystem
  // path*, and backlog #7 binds a slug, not a path (PROJECT-MEMORY-DESIGN §5 D4).
  const skillStore = new SkillStore({
    globalSkillsDir: layout.skillsDir,
    piGlobalSkillsDir: layout.skillsDir,
    projectSkillsDir: null,
    projectName: null,
    legacySkillsDir: layout.skillsDir,
    migrationSentinelPath: path.join(layout.skillsDir, ".scoped-skills-migrated"),
  });

  const dbManager = new DatabaseManager(layout.memoryDir, {
    userMessageCustomTypes: config.userMessageCustomTypes,
  });
  const dbLockPath = path.join(layout.memoryDir, ".pi-hermes-locks.sqlite");

  const core: TenantCore = {
    roots,
    layout,
    config,
    scopeStore,
    profileStore,
    store,
    standingStore,
    skillStore,
    dbManager,
    dbLockPath,
    ready: Promise.resolve(), // replaced below; placeholder keeps the object literal total
    backgroundGate: createBackgroundGate(),
    backfillGate: createScopedBackfillGate(),
    dbClosed: false,
    state: "live",
    refcount: 0,
    consolidatorViews: 0,
    backfillArmed: false,
  };

  // Teardown guard (upstream src/index.ts:138 precedent, kept verbatim in
  // spirit): once the core closed its mirror DB, any later getDb() throws
  // DATABASE_CLOSED_MESSAGE instead of silently re-opening a file nobody
  // tracks — on Windows that reopened handle is what makes erase() EBUSY.
  dbManager.setOpenGuard(() => {
    if (core.dbClosed) throw new Error(DATABASE_CLOSED_MESSAGE);
  });
  // Host config knob, forwarded before the first getDb (upstream src/index.ts:134
  // precedent): quickCheckOnOpen gates the post-open PRAGMA quick_check integrity
  // scan. Unfolded it stays the upstream default (true); reading it here is what
  // keeps `config.quickCheckOnOpen: false` from being a dead key.
  dbManager.setQuickCheckOnOpen(config.quickCheckOnOpen !== false);

  // Seed the mirror from Markdown on tenant creation. New tenants start empty
  // and cost two indexed reads; tenants created by an earlier version get
  // their pre-existing entries indexed. Reconcile fingerprints entries, so a
  // pooled second open (which shares this core) never re-seeds — the pre-pool
  // per-open seed was exactly that cost, unchanged in result.
  const seedSearchMirror = (): void => {
    try {
      reconcileMarkdownMemoryScope(dbManager, scopeStore.getRawEntriesForSync("memory"), "memory", null);
      reconcileMarkdownFailureScopes(dbManager, scopeStore.getRawEntriesForSync("failure"));
      if (profileStore !== null) {
        reconcileMarkdownMemoryScope(dbManager, profileStore.getRawEntriesForSync("user"), "user", null);
      }
    } catch (error: unknown) {
      // A search index is best-effort: Markdown writes must never fail because
      // a stale/corrupt mirror could not be seeded. DatabaseManager quarantines
      // and rebuilds a corrupt file on the next access, so this is recoverable.
      queueMicrotask(() => {
        console.error("[scoped-hermes] search mirror seed failed:", error);
      });
    }
  };

  // The layered facade forwards setMutationObserver to the SCOPE store only;
  // the shared profile needs its own observer or its writes stay invisible to
  // the tenant's current sessions. Core-level once, not per view.
  if (profileStore !== null) {
    profileStore.setMutationObserver((_target, entries) => {
      reconcileMarkdownMemoryScope(dbManager, entries, "user", null);
      return Promise.resolve(undefined);
    });
  }

  const ready = Promise.all([scopeStore.loadFromDisk(), profileStore?.loadFromDisk() ?? Promise.resolve()])
    .then(async () => {
      seedSearchMirror();
      // Recovery sidecars converge only here (pre-pool comment kept): a store
      // that stops being written never reaches saveToDisk, so stale
      // .recovery-* / .retired-* files would otherwise live forever.
      await store.maintainRecoveryFiles();
    })
    .catch((error: unknown) => {
      // Surface the failure without turning it into an unhandled rejection
      // when the host never awaits `ready`.
      queueMicrotask(() => {
        console.error("[scoped-hermes] initial load failed:", error);
      });
    });
  Object.assign(core, { ready });

  return core;
}

/**
 * Get (or create) the tenant core for these roots and bump its refcount.
 * Throws `SCOPED_TENANT_ERASING` while an exclusive erase drains (§2.3).
 * Synchronous check+bump — the same atomicity the E2 probe proved for the old
 * claimedRoots Set, carried over deliberately.
 */
export function acquireTenantCore(options: ScopedHermesOptions, roots: ScopedRoots): TenantCore {
  const key = scopedLayout(roots).memoryDir;
  const existing = tenantCores.get(key);
  if (existing !== undefined) {
    if (existing.state !== "live") {
      throw new Error(
        `SCOPED_TENANT_ERASING: ${key} is being erased; retry after the erase settles`,
      );
    }
    existing.refcount++;
    return existing;
  }
  const core = createTenantCore(options, roots);
  core.refcount = 1;
  tenantCores.set(key, core);
  return core;
}

/**
 * Release one view's reference. Resolves true when the core was actually
 * closed (last view); false while others hold it. Await `ready` before
 * closing so a disk load never races the close (Windows open-file unlink).
 */
export async function releaseTenantView(core: TenantCore): Promise<boolean> {
  if (core.state !== "live") return false; // erase/closed owns the teardown
  core.refcount = Math.max(0, core.refcount - 1);
  if (core.refcount > 0) return false;
  await core.ready;
  // Re-check: an erase (or a re-acquire) may have landed while we awaited.
  if (core.state !== "live" || core.refcount > 0) return false;
  core.state = "closed";
  tenantCores.delete(core.layout.memoryDir);
  core.dbClosed = true;
  core.dbManager.close();
  AtomicLockCoordinator.shared(core.dbLockPath).closeHandle();
  releaseLock(core.roots.storageRoot);
  if (core.roots.sharedRoot !== null) releaseLock(core.roots.sharedRoot);
  return true;
}

/** R5 bound: a wedged gate must never make erase hang forever. */
const ERASE_DRAIN_TIMEOUT_MS = 30_000;

async function drainGates(core: TenantCore): Promise<void> {
  const idle = Promise.all([core.backfillGate.onIdle(), core.backgroundGate.onIdle()]);
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, ERASE_DRAIN_TIMEOUT_MS));
  await Promise.race([idle, timeout]);
}

/**
 * Exclusive tenant erase (§2.3): mark the core unacquirable, stop every view's
 * writes, drain in-flight passes (bounded), then release all resources and rm
 * the directory. Other views' dispose() turns into a no-op — once erasing
 * starts, the core owns the teardown.
 */
export async function eraseTenantCore(core: TenantCore, includeShared: boolean): Promise<void> {
  core.state = "erasing";
  core.dbClosed = true; // live views fail their getDb paths from here on
  await core.ready;
  await drainGates(core);
  core.dbManager.close();
  AtomicLockCoordinator.shared(core.dbLockPath).closeHandle();
  releaseLock(core.roots.storageRoot);
  await fs.rm(core.roots.storageRoot, { recursive: true, force: true });
  tenantCores.delete(core.layout.memoryDir);
  core.state = "closed";
  core.refcount = 0;

  if (includeShared && core.roots.sharedRoot !== null) {
    releaseLock(core.roots.sharedRoot);
    await fs.rm(core.roots.sharedRoot, { recursive: true, force: true });
  }
}

/** Observability / test seam (backfill-gate.pending precedent). */
export function tenantCoreStats(memoryDir: string): {
  refcount: number;
  state: TenantCoreState;
  consolidatorViews: number;
} | undefined {
  const core = tenantCores.get(path.normalize(memoryDir));
  if (core === undefined) return undefined;
  return { refcount: core.refcount, state: core.state, consolidatorViews: core.consolidatorViews };
}
