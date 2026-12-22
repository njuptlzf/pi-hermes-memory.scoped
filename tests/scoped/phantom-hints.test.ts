import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { registerLearnMemoryCommand, type LearnMemoryLineOverride } from "../../src/handlers/learn-memory.js";
import { openScopedHermesMemory, SCOPED_LEARN_OVERRIDES, type ScopedHermesHandle } from "../../src/scoped/entry.js";

/**
 * Both defects in this file are the same shape: user-facing text in this entry
 * tells the reader to run `/memory-sync-markdown`, but no tenant registers that
 * command — following the instruction yields
 * "unknown command". They are separate surfaces, so they get separate fixtures:
 *
 * 1. `/learn-memory-tool` — a ported command whose guide is upstream's
 *    machine-wide tutorial (`src/handlers/learn-memory.ts`). `SCOPED_LEARN_OVERRIDES`
 *    (backlog #15) rewrites the false lines at the registration site.
 * 2. The repeated-external-write error from `MemoryStore` (`src/store/memory-store.ts`)
 *    — `setRepairHint()` replaces its actionable tail (`src/scoped/tenant-core.ts`).
 *
 * The default (upstream) wording each override replaces is pinned in
 * `tests/handlers/learn-memory.test.ts` / `tests/store/memory-store.test.ts`; here
 * we pin the tenant side and that the tenant actually receives it.
 */
const SECTIONS = ["📦", "🔧", "📋", "✅", "🔄", "🏗️", "❓"] as const;

type Handler = (args: string, ctx: unknown) => Promise<void>;

function register(overrides?: readonly LearnMemoryLineOverride[]): (section: string) => Promise<string> {
  const commands = new Map<string, Handler>();
  const pi = {
    registerCommand: (name: string, options: { handler: Handler }) => {
      commands.set(name, options.handler);
    },
  };
  registerLearnMemoryCommand(pi as unknown as Parameters<typeof registerLearnMemoryCommand>[0], overrides);
  const handler = commands.get("learn-memory-tool");
  assert.ok(handler, "learn-memory-tool must register a handler");

  return async (section: string): Promise<string> => {
    const notices: string[] = [];
    const ctx = {
      ui: {
        notify: (message: string) => notices.push(message),
        select: async () => section,
      },
      signal: undefined,
    };
    await handler("", ctx);
    assert.equal(notices.length, 1, `section ${section} must emit exactly one notice`);
    return notices[0]!;
  };
}

async function wholeGuide(overrides?: readonly LearnMemoryLineOverride[]): Promise<string> {
  const run = register(overrides);
  const parts: string[] = [];
  for (const section of SECTIONS) parts.push(await run(section));
  return parts.join("\n");
}

describe("tenant /learn-memory-tool guide", () => {
  it("every override still matches a real upstream line (a dead override would re-expose a phantom)", async () => {
    const upstream = await wholeGuide();
    for (const override of SCOPED_LEARN_OVERRIDES) {
      assert.ok(
        upstream.includes(override.match),
        `override no longer matches anything — update SCOPED_LEARN_OVERRIDES after the upstream sync: ${JSON.stringify(override.match)}`,
      );
    }
  });

  it("names no unregistered command, no machine-wide path, and no legacy mode", async () => {
    const text = await wholeGuide(SCOPED_LEARN_OVERRIDES);

    for (const phantom of [
      "/memory-sync-markdown",
      "~/.pi/agent/memory",
      "projects-memory/",
      "legacy",
      "memoryMode",
    ]) {
      assert.equal(text.includes(phantom), false, `the tenant guide must not mention ${JSON.stringify(phantom)}`);
    }
  });

  it("says what is true inside a tenant instead", async () => {
    const text = await wholeGuide(SCOPED_LEARN_OVERRIDES);

    for (const line of [
      "    Targets: memory, user, failure",
      "    Search past conversations in this tenant",
      "  /memory-preview-context Show the memory policy block",
      "  This tenant always injects the compact policy block.",
      "  There is no second injection mode to switch to.",
      "  /memory-consolidate   Manually trigger memory cleanup",
      "  /memory-index-sessions Import past sessions for search",
      "    → /memory-consolidate to merge entries",
      "    → The mirror re-seeds every time this tenant opens",
      "    → Markdown files live under this tenant's root (ask the host for the path)",
    ]) {
      assert.ok(text.includes(line), `tenant wording missing: ${JSON.stringify(line)}`);
    }
  });

  it("drops exactly the two phantom rows and keeps both ASCII boxes closed", async () => {
    const text = await wholeGuide(SCOPED_LEARN_OVERRIDES);
    const lines = text.split("\n");

    // 8 = a 4-row box (the default prompt block, untouched) + a 4-row box (the
    // searchable-on-demand block, which loses its project axis and backfill row).
    assert.equal(lines.filter((line) => line.trimStart().startsWith("│")).length, 8);
    assert.equal(lines.filter((line) => line.includes("┌")).length, lines.filter((line) => line.includes("└")).length);
  });
});

describe("tenant repeated-external-write error", () => {
  const roots: string[] = [];
  const handles: ScopedHermesHandle[] = [];

  afterEach(async () => {
    for (const handle of handles.splice(0)) await handle.dispose();
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("replaces the /memory-sync-markdown tail with a hint a tenant can follow", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-repair-hint-"));
    roots.push(root);
    const handle = openScopedHermesMemory({ storageRoot: root });
    handles.push(handle);
    await handle.ready;

    await handle.store.add("memory", "existing entry");

    // The same lie as tests/store/memory-store.test.ts: rotate MEMORY.md's
    // fingerprint on every read so every save mismatches and the retry budget
    // runs out deterministically, no racing writer needed.
    const store = handle.store as unknown as { readFileState: (filePath: string) => Promise<unknown> };
    const originalRead = store.readFileState.bind(store);
    const memoryPath = fs.realpathSync(path.join(handle.layout.memoryDir, "MEMORY.md"));
    let lieCounter = 0;
    store.readFileState = async (filePath: string) => {
      const state = (await originalRead(filePath)) as { fingerprint: string };
      if (filePath !== memoryPath) return state;
      lieCounter += 1;
      return { ...state, fingerprint: `mismatch-${lieCounter}-${state.fingerprint}` };
    };

    const result = await handle.store.add("memory", "racing entry");

    assert.equal(result.success, false, "the retry budget must be exhausted");
    assert.match(result.error ?? "", /changed repeatedly/);
    assert.doesNotMatch(result.error ?? "", /memory-sync-markdown/);
    assert.match(result.error ?? "", /no mirror-repair command/);
  });
});
