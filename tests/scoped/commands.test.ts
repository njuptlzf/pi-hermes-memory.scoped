import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { openScopedHermesMemory, type ScopedHermesHandle } from "../../src/scoped/entry.js";
import { MEMORY_FILE } from "../../src/constants.js";
import { createFakePi, fakeHistoryPort } from "./tools.js";

/**
 * Upstream §9 (`src/index.ts:399-407`) registers user-facing commands
 * unconditionally. The scoped entry originally registered none, on the claim
 * that commands were a "TUI-only surface"/`registerCommand` no-op whose output
 * went through `pi.sendMessage()`. All three halves of that were false
 * (2026-12-14 verification): registration is mode-independent, handlers speak
 * `ctx.ui`, and a web host bridges it. Omitting a path upstream runs is a
 * divergence — so the seven that only need tenant-available inputs are ported.
 *
 * Backlog #12/#18 ported the last two (2026-12-22). Their upstream handlers are
 * forced-class — `/memory-consolidate` needs `ctx.model`/`ctx.modelRegistry`
 * plus `execChildPrompt` (auto-consolidate.ts:321-450), `/memory-index-sessions`
 * scans `SESSIONS_DIR` under `AGENT_ROOT` and opens a second DB beside it
 * (index-sessions.ts:14,45-51) — so both ship as fork-owned ports
 * (`src/scoped/maintenance-commands.ts`) that keep the command form and swap
 * only the transport for the injected `complete` / history port. The old
 * "a command form has no consumer" judgement was wrong: registration is
 * mode-independent and `ctx.ui.notify` reaches a web host.
 *
 * One stays out for its constraint:
 *   memory-sync-markdown  — AGENT_ROOT legacy layout scan
 *
 * memory-switch-project left the exclusion list with backlog #14: upstream's
 * handler is a read-only listing, so the scoped port (`src/scoped/
 * switch-project-command.ts`) injects the project root and replaces
 * `process.cwd()` with the view's binding.
 */

const roots: string[] = [];
const handles: ScopedHermesHandle[] = [];

function tempRoot(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hermes-commands-${label}-`));
  roots.push(dir);
  return dir;
}

function openTenant(root: string, options: Partial<Parameters<typeof openScopedHermesMemory>[0]> = {}): ScopedHermesHandle {
  const handle = openScopedHermesMemory({ storageRoot: root, ...options });
  handles.push(handle);
  return handle;
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The nine upstream commands a tenant can serve. */
const PORTED = [
  "memory-pin",
  "memory-insights",
  "memory-skills",
  "memory-interview",
  "learn-memory-tool",
  "memory-switch-project",
  "memory-preview-context",
  "memory-consolidate",
  "memory-index-sessions",
] as const;

/** Each has a constraint that excludes it — see the file header. */
const EXCLUDED = ["memory-sync-markdown"] as const;

describe("#9/#10/#11/#12/#13/#15/#17/#18 — upstream commands ported into the tenant", () => {
  it("1 — mount registers exactly the nine tenant-safe commands", () => {
    const handle = openTenant(tempRoot("ported"));
    const fake = createFakePi();
    handle.mount(fake.pi);

    assert.deepEqual([...fake.commands.keys()].sort(), [...PORTED].sort());
    // Order matters only in that all nine arrive from one registration block.
    assert.equal(fake.commandOrder.length, PORTED.length);
  });

  it("2 — the one excluded command is absent (constraint, not oversight)", () => {
    const handle = openTenant(tempRoot("excluded"));
    const fake = createFakePi();
    handle.mount(fake.pi);

    for (const name of EXCLUDED) {
      assert.equal(fake.commands.has(name), false, `${name} must stay unregistered`);
    }
  });

  it("2b — the mounted learn-memory-tool guide teaches no excluded command and both maintenance commands", async () => {
    // Test 2 checks the registry; this checks the *content* a user reads. The
    // guide is upstream text, so the mount has to hand it the tenant wording
    // (`SCOPED_LEARN_OVERRIDES`) — an unmounted table would pass test 2 and still
    // send the reader to "unknown command".
    const handle = openTenant(tempRoot("learn-guide"));
    const fake = createFakePi();
    handle.mount(fake.pi);

    const command = fake.commands.get("learn-memory-tool");
    assert.ok(command?.handler, "learn-memory-tool must carry a handler");

    const messages: string[] = [];
    for (const section of ["📦", "🔧", "📋", "✅", "🔄", "🏗️", "❓"]) {
      const ctx = {
        ui: {
          notify: (message: string) => messages.push(message),
          select: async () => section,
          confirm: async () => false,
          input: async () => undefined,
        },
        signal: undefined,
      };
      await command.handler("", ctx);
    }

    const text = messages.join("\n");
    assert.ok(text.includes("📋 Commands"), "the Commands section must still render");
    for (const name of ["memory-sync-markdown"]) {
      assert.equal(text.includes(`/${name}`), false, `the mounted guide must not name /${name}`);
    }
    // Both maintenance commands ARE registered now, so their rows must survive:
    // the guide may not hide a command the tenant really serves.
    for (const name of ["memory-consolidate", "memory-index-sessions"]) {
      assert.ok(text.includes(`/${name}`), `the mounted guide must name /${name} — it is registered`);
    }
  });

  it("3 — a ported handler runs and its output reaches ctx.ui.notify", async () => {
    // This is the assertion that would have caught the original claim: the
    // command executes AND its output lands on the channel a host bridges.
    const handle = openTenant(tempRoot("output"));
    const fake = createFakePi();
    handle.mount(fake.pi);

    const command = fake.commands.get("memory-insights");
    assert.ok(command?.handler, "memory-insights must carry a handler");

    const notices: Array<{ message: string; level?: string }> = [];
    const ctx = {
      ui: {
        notify: (message: string, level?: string) => {
          notices.push({ message, level });
        },
        select: async () => null,
        confirm: async () => false,
        input: async () => undefined,
      },
      signal: undefined,
    };

    await command.handler("", ctx);

    assert.equal(notices.length, 1, "one notify, not zero — the output path is live");
    assert.match(notices[0]!.message, /Memory Insights/);
  });

  it("5 — a host that withholds registerCommand declines commands, it does not crash", () => {
    // The host half of the split: stripping the method is the denial signal.
    const handle = openTenant(tempRoot("denied"));
    const tools: string[] = [];
    const pi = {
      on: () => true,
      registerTool: (def: { name: string }) => {
        tools.push(def.name);
        return true;
      },
    } as unknown as Parameters<ScopedHermesHandle["mount"]>[0];

    assert.doesNotThrow(() => handle.mount(pi));
    // The tool surface still mounts — only the command face is withheld.
    assert.ok(tools.includes("memory_search"), "tools must still register");
  });

  it("4 — one mount per handle still holds (commands do not bypass the guard)", () => {
    const handle = openTenant(tempRoot("single-mount"));
    const fake = createFakePi();
    handle.mount(fake.pi);
    assert.throws(() => handle.mount(fake.pi), /SCOPED_HANDLE_ALREADY_MOUNTED/);
  });

  it("6 — /memory-consolidate runs the same pass as handle.compact through the injected completion", async () => {
    const root = tempRoot("cmd-consolidate");
    const memoryDir = path.join(root, "memory");
    fs.mkdirSync(memoryDir, { recursive: true });
    fs.writeFileSync(
      path.join(memoryDir, MEMORY_FILE),
      "alpha verbose duplicate one <!-- created=2026-01-01, last=2026-01-01 -->\n§\n"
      + "alpha verbose duplicate two <!-- created=2026-01-01, last=2026-01-01 -->",
    );
    const plan = JSON.stringify({
      operations: [
        { action: "remove", target: "memory", old_text: "alpha verbose duplicate one" },
        { action: "remove", target: "memory", old_text: "alpha verbose duplicate two" },
        { action: "add", target: "memory", content: "alpha: merged" },
      ],
    });
    let calls = 0;
    const complete = async () => { calls += 1; return { text: plan, ok: true }; };
    const handle = openTenant(root, { complete, config: { memoryCharLimit: 120 } });
    const fake = createFakePi();
    handle.mount(fake.pi);
    const command = fake.commands.get("memory-consolidate");
    assert.ok(command?.handler, "memory-consolidate must carry a handler");

    const notices: Array<{ message: string; level?: string }> = [];
    const ctx = {
      ui: {
        notify: (message: string, level?: string) => notices.push({ message, level }),
        select: async () => null,
        confirm: async () => false,
        input: async () => undefined,
      },
      signal: undefined,
    };
    await command.handler("", ctx);

    assert.ok(calls >= 1, "the injected completion paid for the over-goal pass");
    assert.ok(notices.some((n) => n.message.includes("memory: ✅ consolidated")), JSON.stringify(notices));
    assert.ok(handle.store.capacityUsage("memory") <= handle.store.capacityGoal("memory"));
  });

  it("7 — /memory-consolidate without a completion capability says so instead of throwing", async () => {
    const handle = openTenant(tempRoot("cmd-nocap"));
    const fake = createFakePi();
    handle.mount(fake.pi);
    const command = fake.commands.get("memory-consolidate");
    assert.ok(command?.handler);

    const notices: string[] = [];
    await command.handler("", {
      ui: {
        notify: (message: string) => notices.push(message),
        select: async () => null,
        confirm: async () => false,
        input: async () => undefined,
      },
      signal: undefined,
    });
    assert.ok(
      notices.some((m) => m.includes("without a completion capability")),
      JSON.stringify(notices),
    );
  });

  it("8 — /memory-index-sessions walks the injected history port into this tenant's mirror", async () => {
    const history = fakeHistoryPort([
      { sessionId: "cmd-s1", updatedAt: "2026-11-20T10:00:00Z" },
      { sessionId: "cmd-s2", updatedAt: "2026-11-21T10:00:00Z" },
    ]);
    const handle = openTenant(tempRoot("cmd-reindex"), { history });
    const fake = createFakePi();
    handle.mount(fake.pi);
    const command = fake.commands.get("memory-index-sessions");
    assert.ok(command?.handler, "memory-index-sessions must carry a handler");

    const notices: string[] = [];
    await command.handler("", {
      ui: {
        notify: (message: string) => notices.push(message),
        select: async () => null,
        confirm: async () => false,
        input: async () => undefined,
      },
      signal: undefined,
    });
    const text = notices.join("\n");
    assert.match(text, /Session indexing complete/);
    // The tenant's open-time backfill (armed when a history port is injected)
    // may already have indexed these two sessions before the command runs, in
    // which case the full pass finds them unchanged and reports
    // `Sessions indexed: 0` — the mirror state, not the per-pass delta, is the
    // stable contract here.
    assert.match(text, /Sessions processed: 2/);
    assert.match(text, /📈 Database totals:/);
    assert.match(text, /├─ 2 sessions/);
    assert.match(text, /├─ 2 messages/);
  });

  it("9 — /memory-index-sessions without a history port reports the missing port", async () => {
    const handle = openTenant(tempRoot("cmd-noport"));
    const fake = createFakePi();
    handle.mount(fake.pi);
    const command = fake.commands.get("memory-index-sessions");
    assert.ok(command?.handler);

    const notices: string[] = [];
    await command.handler("", {
      ui: {
        notify: (message: string) => notices.push(message),
        select: async () => null,
        confirm: async () => false,
        input: async () => undefined,
      },
      signal: undefined,
    });
    assert.ok(
      notices.some((m) => m.includes("SCOPED_REINDEX_NO_HISTORY_PORT")),
      JSON.stringify(notices),
    );
  });
});
