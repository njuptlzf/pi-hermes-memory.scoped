/**
 * The two maintenance commands a tenant can serve (backlog #12 / #18).
 *
 * `/memory-consolidate` and `/memory-index-sessions` are user-facing upstream
 * commands (`auto-consolidate.ts:626`, `index-sessions.ts:32`). Neither
 * upstream handler can run inside a tenant, and in both cases the constraint is
 * the transport, never the command form:
 *
 *   - `/memory-consolidate`: upstream's handler consolidates through
 *     `runDirectMemoryCompletion(ctx.model, ctx.modelRegistry)` /
 *     `execChildPrompt` (`auto-consolidate.ts:321-450`). A tenant command
 *     context has no model and the adapter must never spawn a subprocess, so
 *     the pass runs through the host-injected `complete` instead — the same
 *     `runScopedCompaction` the host seam (`handle.compact()`) uses.
 *   - `/memory-index-sessions`: upstream scans `SESSIONS_DIR` under
 *     `AGENT_ROOT` and builds a second `DatabaseManager` beside it
 *     (`index-sessions.ts:14,35,45-51`). A tenant has no sessions directory
 *     (the host owns them) and its mirror DB already exists, so the pass is
 *     `reindexScopedHistory` over the injected `ctx.history` port — the same
 *     path `handle.reindexSessions()` exposes, retention-guarded identically.
 *
 * Both ports keep upstream's shape where it is still true: the same command
 * names, the same progress/result wording, the same "nothing to do" phrasings,
 * and a best-effort `ctx.ui.notify` (a stale command context must not turn a
 * finished pass into an error). What they replace is exactly the transport and
 * the target axis, and each replacement is named in the output where it
 * matters (tenant wording says "this tenant" / "retention window", never a
 * machine-wide path).
 *
 * Registration is unconditional, matching upstream (index.ts:399-407): a tenant
 * opened without the capability a pass needs still HAS the command, and
 * invoking it names the missing injection (`skipped: "no-completion"` /
 * `SCOPED_REINDEX_NO_*`) instead of answering "unknown command". The
 * `/learn-memory-tool` guide's command rows therefore stay true in every
 * tenant, which is the phantom-hint invariant this repo enforces.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CompactionTarget, ScopedCompactionResult } from "./compaction.js";
import type { SessionBackfillStats } from "./session-search.js";

/** Display names, matching upstream's target labels where they exist. */
const TARGET_LABEL: Record<CompactionTarget, string> = {
  memory: "memory",
  failure: "failure",
  project: "project",
};

export interface ScopedConsolidateCommandDeps {
  /** The passes this tenant will walk, in order (for the opening count). */
  readonly targets: readonly CompactionTarget[];
  /** One bounded pass; `onStart` fires per target that costs a completion. */
  readonly compact: (
    onStart?: (target: CompactionTarget) => void,
  ) => Promise<ScopedCompactionResult>;
}

/**
 * `/memory-consolidate` — one bounded shrink pass over this tenant's stores.
 *
 * Result semantics are the shared `ScopedCompactionResult`:
 * `skipped` = no completion capability, `deferred` = the background gate is
 * held by review/flush/correction, per-target `noop` = already within goal.
 */
export function registerConsolidateCommand(
  pi: ExtensionAPI,
  deps: ScopedConsolidateCommandDeps,
): void {
  pi.registerCommand("memory-consolidate", {
    description: "Manually trigger memory consolidation to free up space",

    async handler(_args, ctx) {
      const count = deps.targets.length;
      // Best-effort, exactly like upstream: a stale command context must not
      // stop the pass from running.
      try {
        ctx.ui.notify(
          `🔄 Starting memory consolidation for ${count} target${count === 1 ? "" : "s"}...`,
          "info",
        );
      } catch {
        // Progress feedback only.
      }

      let result: ScopedCompactionResult;
      try {
        result = await deps.compact((target) => {
          try {
            ctx.ui.notify(`⏳ Consolidating ${TARGET_LABEL[target]}...`, "info");
          } catch {
            // Progress feedback only.
          }
        });
      } catch (error) {
        ctx.ui.notify(
          `❌ Memory consolidation failed: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
        return;
      }

      if (result.skipped === "no-completion") {
        ctx.ui.notify(
          "❌ Memory consolidation is unavailable: this tenant was opened without a completion capability.",
          "error",
        );
        return;
      }
      if (result.deferred) {
        ctx.ui.notify(
          "⚠️ A background review, flush or correction pass is running — nothing was consolidated here; retry shortly.",
          "info",
        );
        return;
      }

      const lines = result.targets.map((pass) => {
        const label = TARGET_LABEL[pass.target];
        if (pass.noop) return `${label}: (within capacity goal, nothing to consolidate)`;
        if (pass.consolidated) return `${label}: ✅ consolidated`;
        return `${label}: ❌ ${pass.error ?? "not consolidated"}`;
      });

      const summary = `\n  🔄 Memory Consolidation\n  ${"─".repeat(30)}\n${lines
        .map((line) => `  ${line}`)
        .join("\n")}`;
      try {
        ctx.ui.notify(summary, "info");
      } catch {
        // A consolidation pass can indirectly trigger a runtime reload; the
        // original command ctx is stale by then, so exit quietly.
      }
    },
  });
}

export interface ScopedIndexSessionsCommandDeps {
  /** One-shot full reindex; resolves with stats instead of rejecting (R2 note). */
  readonly reindexSessions: () => Promise<SessionBackfillStats>;
  /** Mirror totals after the pass (tenant-owned DB — no second connection). */
  readonly totals: () => { totalSessions: number; totalMessages: number; projects: readonly { project: string; sessions: number; messages: number }[] };
}

/**
 * `/memory-index-sessions` — full reindex of this tenant's session mirror.
 *
 * Upstream prints "Found N session files across M projects" after a directory
 * preflight; a tenant's authoritative list IS the injected history port, so the
 * count arrives from the pass itself (`sessionsProcessed`) and the opening
 * notice states what is being scanned instead of inventing a number.
 */
export function registerIndexSessionsCommand(
  pi: ExtensionAPI,
  deps: ScopedIndexSessionsCommandDeps,
): void {
  pi.registerCommand("memory-index-sessions", {
    description: "Import past Pi sessions into the search database",

    async handler(_args, ctx) {
      ctx.ui.notify("🔍 Scanning this tenant's saved sessions...", "info");

      let stats: SessionBackfillStats;
      try {
        stats = await deps.reindexSessions();
      } catch (error) {
        ctx.ui.notify(
          `❌ Session indexing failed: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
        return;
      }

      let output = "\n✅ Session indexing complete!\n\n";
      output += "📊 Results:\n";
      output += `├─ Sessions processed: ${stats.sessionsProcessed}\n`;
      output += `├─ Sessions indexed: ${stats.sessionsIndexed}\n`;
      output += `├─ Sessions skipped (already indexed): ${stats.sessionsSkipped}\n`;
      if (stats.expiredSkipped > 0) {
        output += `├─ Sessions skipped (outside retention): ${stats.expiredSkipped}\n`;
      }
      output += `└─ Messages indexed: ${stats.messagesIndexed}\n`;

      if (stats.aborted) {
        output += "\n⚠️ Stopped early: this tenant was disposed mid-pass. Progress already written is kept — run the command again to finish.\n";
      }

      let totals: ReturnType<ScopedIndexSessionsCommandDeps["totals"]> | null = null;
      try {
        totals = deps.totals();
      } catch {
        // Totals are a summary nicety; never fail a finished pass over them.
      }
      if (totals) {
        if (totals.projects.length > 0) {
          output += "\n📁 Sessions indexed:\n";
          for (const project of totals.projects) {
            output += `├─ ${project.project}: ${project.sessions} sessions, ${project.messages} messages\n`;
          }
        }
        output += "\n📈 Database totals:\n";
        output += `├─ ${totals.totalSessions} sessions\n`;
        output += `├─ ${totals.totalMessages} messages\n`;
        output += `└─ ${totals.projects.length} projects\n`;
      }

      if (stats.errors.length > 0) {
        output += `\n⚠️ Errors (${stats.errors.length}):\n`;
        for (const error of stats.errors.slice(0, 3)) {
          output += `├─ ${error}\n`;
        }
        if (stats.errors.length > 3) {
          output += `└─ ... and ${stats.errors.length - 3} more\n`;
        }
      }

      output += "\n💡 Use the session_search tool to search across indexed sessions.";

      ctx.ui.notify(output, "info");
    },
  });
}
