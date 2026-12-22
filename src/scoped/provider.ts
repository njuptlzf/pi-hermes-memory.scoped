/**
 * Host-neutral memory-provider descriptor for the scoped hermes fork.
 *
 * Shape only — no import from any host SDK, because this module is loaded by a
 * server that must not be a compile-time dependency of the memory engine. The
 * host's own interface (`MemoryProvider`) is satisfied structurally, which is
 * also why a host can swap this module out without touching its build.
 *
 * Entry point for a host that registers providers from configuration:
 *   memoryProviders: ["@njuptlzf/pi-hermes-memory.scoped/scoped-provider"]
 *
 * The load-bearing decision here is `selfInjects: false`: upstream hermes
 * appends its policy section in `before_agent_start`, which silently does
 * nothing in a host that does not bind extensions. Handing the text to the host
 * makes the injection explicit instead of accidentally absent.
 */

import { openScopedHermesMemory, type ScopedHermesHandle, type ScopedMemoryTuning } from "./entry.js";
import type { MemoryCompletion } from "./completion-types.js";
import type { MemoryHistoryPort } from "./history-types.js";
import type { CompletionLimits } from "./completion-guard.js";
import {
  createScopedTelemetry,
  type ScopedMetricEvent,
  type ScopedMetricsSnapshot,
} from "./observability.js";

/** Must equal package.json `version`; a test asserts it, so a release cannot drift. */
export const PROVIDER_VERSION = "0.13.0-scoped.4";

export const PROVIDER_ID = "hermes-scoped";

interface ProviderContext {
  /** Absolute, host-computed, one per (user, product, qual). */
  readonly storageRoot: string;
  /**
   * Absolute, host-computed, one per USER. Shared by every scope of that user.
   * Omit it and the tenant is scope-only.
   */
  readonly sharedRoot?: string | null;
  readonly agentDir?: string;
  readonly scope?: { readonly userId: string; readonly productId: string; readonly qual: string };
  /**
   * The project this session belongs to, named by the host (backlog #7).
   *
   * The tenant never discovers it: upstream's `detectProject` reads
   * `os.homedir()` / `process.cwd()` (`src/project.ts:100-101`) and
   * `AGENT_ROOT` (`src/paths.ts:59-62`), none of which exist under a
   * host-computed tenant root. One path segment → the bucket
   * `<tenant root>/projects/<project>`; omitted → the project target stays
   * inert. A host derives the value from whatever it already knows (session
   * metadata, a repo slug, product config) — the provider does not guess.
   */
  readonly project?: string;
  /**
   * Host-injected background LLM completion. Optional: when absent, the tenant
   * mounts read/write + search but no auto-consolidation, and the memory write
   * path is unaffected. Structurally matches the host's MemoryCompletion.
   */
  readonly complete?: MemoryCompletion;
  /**
   * Read-only view of this scope's saved sessions (agent-chat PR #17).
   * Optional: a host without it still gets current-session indexing.
   */
  readonly history?: MemoryHistoryPort;
  /** Host correlation id propagated to every metric event. Optional. */
  readonly traceId?: string;
  /** Per-event metric sink. Must never throw into the host. Optional. */
  readonly onMetric?: (event: ScopedMetricEvent) => void;
  /** Defensive limits for background completions. Host limits still win. */
  readonly completionLimits?: CompletionLimits;
  /**
   * Policy knobs forwarded to the tenant (review cadence, tool-call trigger,
   * prompt budget). Optional; absent means upstream defaults. Structural shape
   * — the provider still imports no host SDK.
   */
  readonly tuning?: ScopedMemoryTuning;
  /**
   * Host data-governance requirements (agent-chat `MemoryPolicy`, mirrored
   * structurally — same no-import discipline as `history`). Currently
   * `dataRetentionDays`; forwarded to the tenant, where it outranks
   * `tuning.retentionDays`. Optional: a host without it keeps upstream
   * defaults.
   */
  readonly policy?: { readonly dataRetentionDays?: number };
}

interface ProviderSession {
  readonly providerId: string;
  readonly factory: (pi: unknown) => void;
  readonly selfInjects: boolean;
  readonly traceId: string;
  /** Bounded metrics window; aggregates include success rate, P95 and cost. */
  metrics(): ScopedMetricsSnapshot;
  promptSection(): Promise<string>;
  erase(options?: { readonly includeShared?: boolean }): Promise<void>;
  dispose(): Promise<void>;
  /**
   * Bounded compaction, mapped to the host's MaintenanceResult shape
   * (agent-chat memory-provider.ts). The handle's per-target detail stays
   * on the handle for direct openScopedHermesMemory users.
   */
  compact(): Promise<{
    readonly affected: number;
    readonly errors: readonly string[];
    readonly skipped?: boolean;
    readonly deferred?: boolean;
  }>;
  /** Same MaintenanceResult mapping for the reindex action (§2.4 cross-check). */
  reindexHistory(): Promise<{
    readonly affected: number;
    readonly errors: readonly string[];
    readonly skipped?: boolean;
    readonly deferred?: boolean;
  }>;
}

/**
 * 能力声明（host-neutral 形状，结构化匹配宿主协议，不 import 宿主 SDK）。
 *
 * `sharedProfile: true` = 该实现真的把 `target:"user"` 写进 `<sharedRoot>/profile/USER.md`，
 * 且 `erase()` 默认只删 scope、显式 `erase({includeShared:true})` 才删用户画像
 * （tests/scoped/shared-layer.test.ts + multi-tenant.test.ts 钉住）。宿主据此在
 * "产品声明依赖跨会话画像但选了不支持的 provider"时告警，而不是静默丢失能力。
 */
export interface ScopedHermesProviderCapabilities {
  readonly sharedProfile?: boolean;
  /**
   * true = honours `ctx.project` by binding a project store under the tenant
   * root (TASKS #7; tests/scoped/project-memory.test.ts and the provider-port
   * case in tests/scoped/provider.test.ts are the behaviour side). A host that
   * owns a project concept but picks a provider without this flag gets the
   * mismatch warning instead of a silently inert `target:"project"`.
   */
  readonly projectAxis?: boolean;
  /**
   * true = honours `ctx.policy.dataRetentionDays` by pruning the per-scope
   * session mirror past the window (PR #36's `runScopedSessionRetention`;
   * tests/scoped/session-maintenance.test.ts + policy-retention cases).
   * Sessions still live in the host's HistoryStore — the promise is about
   * the memory layer's retrievability, not about deleting user history.
   */
  readonly dataRetention?: boolean;
  /**
   * true = honours `session.compact()` (MEMORY-COMPACT-DESIGN.md): one call
   * brings the per-scope memory + failure stores back inside their capacity
   * goal through the injected completion, or reports honestly. The host-side
   * port shape is `MaintenanceResult` — provider.ts maps it below; the rich
   * per-target detail stays on the handle for direct users.
   */
  readonly memoryCompaction?: boolean;
  /**
   * true = honours `session.reindexHistory()` (SESSION-REINDEX-DESIGN.md): a
   * full one-shot rebuild of the per-scope session mirror from ctx.history,
   * retention-guarded at call time. Named with the HOST's capability word —
   * the host record owns the vocabulary; this replaces the record's early
   * `sessionReindex` drift (unified 2026-11-28, agent-chat PR #30).
   */
  readonly historyReindex?: boolean;
}

export interface ScopedHermesProvider {
  readonly id: string;
  readonly version: string;
  /** 能力声明；宿主可读取它做能力不匹配告警。缺省视为不支持。 */
  readonly capabilities?: ScopedHermesProviderCapabilities;
  open(ctx: ProviderContext): Promise<ProviderSession>;
}

const provider: ScopedHermesProvider = {
  id: PROVIDER_ID,
  version: PROVIDER_VERSION,
  capabilities: {
    sharedProfile: true,
    dataRetention: true,
    memoryCompaction: true,
    historyReindex: true,
    projectAxis: true,
  },
  async open(ctx) {
    // Created before validation so a rejected open is still observable with
    // the host's trace id (or a generated one when the host did not supply it).
    const telemetry = createScopedTelemetry({ traceId: ctx?.traceId, onMetric: ctx?.onMetric });
    return telemetry.measure("open", undefined, async () => {
      if (typeof ctx?.storageRoot !== "string" || ctx.storageRoot.trim() === "") {
        throw new Error("hermes-scoped: open() requires an absolute storageRoot");
      }
      const tenant: ScopedHermesHandle = openScopedHermesMemory({
        storageRoot: ctx.storageRoot,
        sharedRoot: ctx.sharedRoot ?? null,
        complete: ctx.complete,
        // Host capability, structurally matched — no SDK import in this module.
        history: ctx.history,
        telemetry,
        completionLimits: ctx.completionLimits,
        tuning: ctx.tuning,
        // Host governance requirement; structurally matched, no SDK import.
        policy: ctx.policy,
        // Host-named project bucket (#7); absent → the project target is inert.
        project: ctx.project,
      });
      return {
        providerId: PROVIDER_ID,
        selfInjects: false,
        traceId: telemetry.traceId,
        metrics: () => tenant.metrics(),
        factory: (pi) => {
          tenant.mount(pi as Parameters<ScopedHermesHandle["mount"]>[0]);
        },
        promptSection: () => tenant.promptSection(),
        erase: (options) => tenant.erase(options),
        dispose: () => tenant.dispose(),
        // Host-shape mapping (MEMORY-COMPACT-DESIGN.md §2.4): counts and
        // status text only — never memory content. affected = targets that
        // actually did work; skipped/deferred pass through verbatim.
        compact: async () => {
          const r = await tenant.compact();
          return {
            affected: r.targets.filter((t) => t.consolidated && !t.noop).length,
            errors: r.targets
              .filter((t) => !t.consolidated && t.error !== undefined)
              .map((t) => `${t.target}: ${t.error}`),
            ...(r.skipped !== undefined ? { skipped: true } : {}),
            ...(r.deferred ? { deferred: true } : {}),
          };
        },
        // SESSION-REINDEX-DESIGN.md §2.4 mapping: sessionsIndexed = rows the
        // walk actually gained (re-INDEXing an unchanged mirror legitimately
        // reports affected 0 — the pass still ran and reconciled); errors carry
        // the stats failure texts plus a stable note when the guards rejected.
        // Host names the action `reindexHistory`; the handle keeps `reindexSessions`.
        reindexHistory: async () => {
          try {
            const stats = await tenant.reindexSessions();
            return {
              affected: stats.sessionsIndexed,
              errors: stats.errors,
              ...(stats.aborted ? { deferred: true } : {}),
            };
          } catch (error) {
            // Guard rejections (no session search / no history port) are a
            // precondition miss for the host, not a crash: MaintenanceResult
            // has no content field anyway, so surface the stable code only.
            return { affected: 0, errors: [String(error).slice(0, 200)], skipped: true };
          }
        },
      };
    });
  },
};

export default provider;
