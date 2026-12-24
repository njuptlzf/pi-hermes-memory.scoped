import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createScopedHermesMemory,
  type ScopedHermesHandle,
} from "../../src/scoped/entry.js";
import type { MemoryCompletion } from "../../src/scoped/completion-types.js";
import { MEMORY_FILE } from "../../src/constants.js";
import {
  readOverflowEpisodes,
  writeOverflowEpisodes,
} from "../../src/store/overflow-episodes.js";

/**
 * Policy-only overflow-episode lifecycle sweep (TASKS #28).
 * Design contract: docs/fork/OVERFLOW-SWEEP-DESIGN.md §6 (T1–T7).
 */

const roots: string[] = [];
const handles: ScopedHermesHandle[] = [];

type Handler = (...args: any[]) => any;

function tempRoot(label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `hermes-ovsweep-${label}-`));
  roots.push(dir);
  return dir;
}

function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on(event: string, fn: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerTool() { return true; },
    registerCommand() {},
  } as unknown as ExtensionAPI;
  return {
    pi,
    async emit(event: string, payload: unknown = {}): Promise<void> {
      for (const fn of handlers.get(event) ?? []) await fn(payload, {});
    },
  };
}

function seedMemory(dir: string, texts: string[]): void {
  fs.mkdirSync(dir, { recursive: true });
  const encoded = texts.map(
    (t) => `${t} <!-- created=2026-01-01, last=2026-01-01 -->`,
  );
  fs.writeFileSync(path.join(dir, MEMORY_FILE), encoded.join("\n§\n"));
}

function shrinkPlan(target: string, oldTexts: string[], merged: string): string {
  return JSON.stringify({
    operations: [
      ...oldTexts.map((old_text) => ({ action: "remove", target, old_text })),
      { action: "add", target, content: merged },
    ],
  });
}

/** Counting completion stub returning fixed JSON text (or per-call responder). */
function stubCompletion(respond: (callIndex: number, userPrompt: string) => string) {
  let calls = 0;
  const prompts: string[] = [];
  const complete: MemoryCompletion = async (req) => {
    const idx = calls++;
    const prompt = req.userPrompt;
    prompts.push(prompt);
    return { text: respond(idx, prompt), ok: true };
  };
  return { complete, calls: () => calls, prompts };
}

async function backdateOpenEpisodes(memoryDir: string): Promise<void> {
  const state = await readOverflowEpisodes(memoryDir);
  const openKeys = Object.keys(state).filter((k) => state[k].openAt !== null);
  assert.ok(openKeys.length > 0, `expected an armed episode in ${memoryDir}, got ${JSON.stringify(state)}`);
  for (const key of openKeys) {
    state[key] = { openAt: Date.now() - 120_000, cooldownUntil: 0 };
  }
  await writeOverflowEpisodes(memoryDir, state);
}

async function allEpisodesClosed(memoryDir: string): Promise<boolean> {
  const state = await readOverflowEpisodes(memoryDir);
  const values = Object.values(state);
  return values.length > 0 && values.every((e) => e.openAt === null);
}

async function waitFor(predicate: () => Promise<boolean>, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const tick = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => {});
  // Policy-only sweep runs fire-and-forget past episode-close; let its tail
  // settle and retry on Windows' transient directory-handle locks.
  await tick(80);
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

const THREE_VERBOSE = [
  "alpha verbose duplicate one with plenty of repeated padding words here",
  "alpha verbose duplicate two with plenty of repeated padding words here",
  "alpha verbose duplicate three with extra padding words",
];

describe("scoped policy-only overflow-episode lifecycle sweep (TASKS #28)", () => {
  it("T1: sweeps an aged scope episode on session_start, consolidates and reloads, then closes with cooldown", async () => {
    const root = tempRoot("t1");
    const memoryDir = path.join(root, "memory");
    seedMemory(memoryDir, THREE_VERBOSE.slice(0, 2));

    const stub = stubCompletion(() =>
      shrinkPlan("memory", ["alpha verbose duplicate one", "alpha verbose duplicate two", "alpha verbose duplicate three"], "alpha merged concise"),
    );
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      complete: stub.complete,
      config: { memoryCharLimit: 140, overflowGraceMs: 60_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;

    const added = await handle.store.add("memory", THREE_VERBOSE[2]);
    assert.equal(added.success, true, JSON.stringify(added));
    assert.equal(handle.store.capacityGoal("memory"), 140);
    await backdateOpenEpisodes(memoryDir);
    const beforeCooldown = Date.now();

    await fake.emit("session_start");
    await waitFor(() => allEpisodesClosed(memoryDir), "scope episode closed by sweep");

    assert.equal(stub.calls(), 1, "one consolidation call for one open target episode");
    assert.ok(handle.store.getMemoryEntries().some((e) => e.includes("alpha merged concise")),
      `in-memory store reloaded after consolidation: ${JSON.stringify(handle.store.getMemoryEntries())}`);
    assert.ok(fs.readFileSync(path.join(memoryDir, MEMORY_FILE), "utf-8").includes("alpha merged concise"));
    const state = await readOverflowEpisodes(memoryDir);
    for (const ep of Object.values(state)) {
      if (ep.openAt === null) assert.ok(ep.cooldownUntil > beforeCooldown, "cooldown stamped into the future");
    }

    // Cooldown + closed episode: a second session_start does not re-consolidate.
    await fake.emit("session_start");
    await tick(80);
    assert.equal(stub.calls(), 1);
  });

  it("T2: leaves an episode inside overflowGraceMs untouched at session_start", async () => {
    const root = tempRoot("t2");
    const memoryDir = path.join(root, "memory");
    seedMemory(memoryDir, THREE_VERBOSE.slice(0, 2));
    const stub = stubCompletion(() => shrinkPlan("memory", ["alpha verbose"], "short"));
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      complete: stub.complete,
      config: { memoryCharLimit: 140, overflowGraceMs: 600_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;
    await handle.store.add("memory", THREE_VERBOSE[2]);

    await fake.emit("session_start");
    await tick(120);

    assert.equal(stub.calls(), 0, "grace window still open — no LLM pass");
    const state = await readOverflowEpisodes(memoryDir);
    assert.ok(Object.values(state).some((e) => e.openAt !== null), "episode stays open");
  });

  it("T3: honors projectCharLimit, binds project consolidator with toolTarget=project, and loads project store before sweeping", async () => {
    const root = tempRoot("t3");
    const slug = "demo";
    // Seed project store on disk only; do NOT load projectStore in memory.
    const expectedProjectDir = path.join(root, "memory", "projects", slug);
    seedMemory(expectedProjectDir, THREE_VERBOSE);
    // Scope memory stays tiny and under goal so no scope episode exists.
    seedMemory(path.join(root, "memory"), ["tiny scope note"]);

    const stub = stubCompletion(() =>
      shrinkPlan("project", ["alpha verbose duplicate one", "alpha verbose duplicate two", "alpha verbose duplicate three"], "project merged concise"),
    );
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      project: slug,
      complete: stub.complete,
      config: { memoryCharLimit: 5000, projectCharLimit: 140, overflowGraceMs: 60_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;

    assert.equal(handle.projectStore!.capacityGoal("memory"), 140,
      "projectCharLimit must be the project store's memory budget (upstream src/index.ts:225)");
    assert.equal(handle.projectStore!.getMemoryEntries().length, 0,
      "precondition: projectStore is not loaded by core.ready");

    // Arm an episode directly in the project's sidecar keyed by the store's identity,
    // without touching in-memory entries (so only loadFromDisk makes them visible).
    const identity = await handle.projectStore!.getStorageIdentity("memory");
    await writeOverflowEpisodes(expectedProjectDir, {
      [identity]: { openAt: Date.now() - 120_000, cooldownUntil: 0 },
    });

    await fake.emit("session_start");
    await waitFor(() => allEpisodesClosed(expectedProjectDir), "project episode closed by sweep");

    assert.equal(stub.calls(), 1, "only the project episode was due");
    assert.ok(stub.prompts[0].includes("target: 'project'"), `prompt must label target 'project': ${stub.prompts[0]}`);
    assert.ok(handle.projectStore!.getMemoryEntries().some((e) => e.includes("project merged concise")),
      `projectStore loaded from disk and reloaded after sweep: ${JSON.stringify(handle.projectStore!.getMemoryEntries())}`);
    assert.deepEqual(handle.store.getMemoryEntries().some((e) => e.includes("project merged concise")), false,
      "project consolidation never writes into scope memory");
  });

  it("T4: with sharedRoot (layered facade) sweeps core.scopeStore without LAYERED_STORE_UNROUTED and never touches profileStore", async () => {
    const base = tempRoot("t4-base");
    const scope = path.join(base, "scope");
    const shared = path.join(base, "profile");
    seedMemory(path.join(scope, "memory"), THREE_VERBOSE.slice(0, 2));
    seedMemory(shared, ["user prefers concise answers"]);

    const stub = stubCompletion(() =>
      shrinkPlan("memory", ["alpha verbose duplicate one", "alpha verbose duplicate two", "alpha verbose duplicate three"], "alpha scope merged"),
    );
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: scope,
      sharedRoot: shared,
      complete: stub.complete,
      config: { memoryCharLimit: 140, overflowGraceMs: 60_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;

    // handle.store is the layered Proxy here; runOverflowSweep on it would throw LAYERED_STORE_UNROUTED.
    assert.throws(() => (handle.store as any).runOverflowSweep, /LAYERED_STORE_UNROUTED/);

    const added = await handle.store.add("memory", THREE_VERBOSE[2]);
    assert.equal(added.success, true);
    await backdateOpenEpisodes(path.join(scope, "memory"));
    const profileBefore = handle.profileStore!.getUserEntries().join("§");

    await fake.emit("session_start");
    await waitFor(() => allEpisodesClosed(path.join(scope, "memory")), "scope episode closed under layered store");

    assert.ok(handle.store.getMemoryEntries().some((e) => e.includes("alpha scope merged")));
    assert.equal(handle.profileStore!.getUserEntries().join("§"), profileBefore, "profile never swept or rewritten");
    assert.equal(fs.existsSync(path.join(shared, ".overflow-episodes.json")), false);
    assert.equal(stub.calls(), 1);
  });

  it("T5: without an injected completion no consolidator is bound and session_start is a clean no-op", async () => {
    const root = tempRoot("t5");
    const memoryDir = path.join(root, "memory");
    seedMemory(memoryDir, THREE_VERBOSE.slice(0, 2));
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      config: { memoryCharLimit: 140 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;

    const added = await handle.store.add("memory", THREE_VERBOSE[2]);
    assert.equal(added.success, true, "policy-only write still lands without completion");
    const before = handle.store.getMemoryEntries().join("§");

    await fake.emit("session_start");
    await tick(80);

    assert.equal(handle.store.getMemoryEntries().join("§"), before);
    assert.deepEqual(await readOverflowEpisodes(memoryDir), {}, "no episode armed without consolidator");
  });

  it("T6: waits for the shared backgroundGate when compact() holds it, then runs instead of dropping", async () => {
    const root = tempRoot("t6");
    const memoryDir = path.join(root, "memory");
    seedMemory(memoryDir, THREE_VERBOSE.slice(0, 2));

    let releaseCompact!: () => void;
    const compactGate = new Promise<void>((resolve) => { releaseCompact = resolve; });
    let compactStarted!: () => void;
    const compactBegan = new Promise<void>((resolve) => { compactStarted = resolve; });

    let calls = 0;
    const complete: MemoryCompletion = async () => {
      const idx = calls++;
      if (idx === 0) {
        compactStarted();
        await compactGate;
        // Non-shrinking compact leaves entries + episode intact for the sweep.
        return { text: JSON.stringify({ operations: [] }), ok: true };
      }
      return {
        text: shrinkPlan("memory", ["alpha verbose duplicate one", "alpha verbose duplicate two", "alpha verbose duplicate three"], "alpha after gate"),
        ok: true,
      };
    };

    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      complete,
      config: { memoryCharLimit: 140, overflowGraceMs: 60_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;
    await handle.store.add("memory", THREE_VERBOSE[2]);
    await backdateOpenEpisodes(memoryDir);

    const compactPromise = handle.compact();
    await compactBegan;
    assert.equal(calls, 1, "compact holds backgroundGate and is inside its completion");

    await fake.emit("session_start");
    await tick(80);
    assert.equal(calls, 1, "sweep must not run concurrently with compact on the shared gate");

    releaseCompact();
    await compactPromise;
    await waitFor(() => allEpisodesClosed(memoryDir), "sweep ran after compact released the gate");

    assert.equal(calls, 2, "queued sweep ran exactly once after the slot freed");
    assert.ok(handle.store.getMemoryEntries().some((e) => e.includes("alpha after gate")));
  });

  it("T7: without a project slug only the scope store is swept and project dirs stay clean", async () => {
    const root = tempRoot("t7");
    const memoryDir = path.join(root, "memory");
    seedMemory(memoryDir, THREE_VERBOSE.slice(0, 2));
    const stub = stubCompletion(() =>
      shrinkPlan("memory", ["alpha verbose duplicate one", "alpha verbose duplicate two", "alpha verbose duplicate three"], "alpha solo merged"),
    );
    const fake = fakePi();
    const handle = createScopedHermesMemory({
      storageRoot: root,
      complete: stub.complete,
      config: { memoryCharLimit: 140, overflowGraceMs: 60_000 },
    })(fake.pi);
    handles.push(handle);
    await handle.ready;
    assert.equal(handle.projectStore, null);
    await handle.store.add("memory", THREE_VERBOSE[2]);
    await backdateOpenEpisodes(memoryDir);

    await fake.emit("session_start");
    await waitFor(() => allEpisodesClosed(memoryDir), "scope swept without project slug");

    assert.equal(stub.calls(), 1);
    assert.equal(handle.project, null);
    const projectsRoot = handle.layout.projectsRoot;
    const leftovers = fs.existsSync(projectsRoot) ? fs.readdirSync(projectsRoot).filter((n) => n !== ".pi-hermes-locks.sqlite") : [];
    assert.deepEqual(leftovers, [], "no project directories created by the sweep");
  });
});
