import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setupScopedReviewFlush } from "../../src/scoped/review-flush.js";
import { setupScopedCorrectionDetector } from "../../src/scoped/correction.js";
import { defaultMemoryConfig } from "../../src/config.js";
import { MemoryStore } from "../../src/store/memory-store.js";
import { DatabaseManager } from "../../src/store/db.js";
import { indexCurrentSession } from "../../src/store/session-indexer.js";

/**
 * #26 userMessageCustomTypes (CAP-45) — the host-designated custom message
 * types must reach every message projection site: review/flush conversation
 * content, correction detection, and the session search index.
 */

interface Handler { (event: any, ctx: any): Promise<void> | void }

function mount(): { pi: ExtensionAPI; handlers: Map<string, Handler> } {
  const handlers = new Map<string, Handler>();
  const pi = { on(event: string, handler: Handler) { handlers.set(event, handler); } } as unknown as ExtensionAPI;
  return { pi, handlers };
}

const customEntry = (text: string) => ({
  type: "custom_message",
  id: "c1",
  timestamp: new Date().toISOString(),
  customType: "example.input",
  content: text,
  display: true,
});

const customCtx = { sessionManager: { getBranch: () => [customEntry("secret custom user request")] } } as any;

const roots: string[] = [];
function tempStore(): MemoryStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-umt-"));
  roots.push(dir);
  return new MemoryStore({ memoryDir: dir });
}

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("#26 userMessageCustomTypes — review/flush projection", () => {
  it("a configured custom message reaches the review prompt's conversation parts", async () => {
    const { pi, handlers } = mount();
    let prompt = "";
    setupScopedReviewFlush(pi, {
      store: tempStore(),
      complete: async (req) => { prompt = req.userPrompt; return { text: "{}", ok: true }; },
      config: { ...defaultMemoryConfig(), userMessageCustomTypes: ["example.input"] },
      reviewEveryTurns: 1,
      nudgeMode: "turn",
      minUserTurnsBeforeReview: 0,
    });

    await handlers.get("turn_end")!({ toolResults: [] }, customCtx);

    assert.match(prompt, /secret custom user request/);
  });

  it("without the configured type the custom message is not projected", async () => {
    const { pi, handlers } = mount();
    let called = 0;
    setupScopedReviewFlush(pi, {
      store: tempStore(),
      complete: async () => { called++; return { text: "{}", ok: true }; },
      reviewEveryTurns: 1,
      nudgeMode: "turn",
      minUserTurnsBeforeReview: 0,
    });

    await handlers.get("turn_end")!({ toolResults: [] }, customCtx);

    assert.equal(called, 0, "an unconfigured custom message leaves only zero parts, so review short-circuits");
  });
});

describe("#26 userMessageCustomTypes — correction detection", () => {
  it("a configured custom message can be the correction text", async () => {
    const { pi, handlers } = mount();
    let called = 0;
    let prompt = "";
    setupScopedCorrectionDetector(pi, {
      store: tempStore(),
      complete: async (req) => { called++; prompt = req.userPrompt; return { text: "{}", ok: true }; },
      config: { ...defaultMemoryConfig(), userMessageCustomTypes: ["example.input"] },
    });

    await handlers.get("message_end")!({ message: { role: "custom", customType: "example.input", content: "no, use pnpm instead", display: true, timestamp: Date.now() } }, customCtx);
    await handlers.get("turn_end")!({}, customCtx);

    assert.equal(called, 1);
    assert.match(prompt, /use pnpm instead/);
  });
});

describe("#26 userMessageCustomTypes — session search index", () => {
  it("indexCurrentSession stores the configured custom message (and not without the option)", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-umt-db-"));
    roots.push(root);
    const snapshot = {
      getHeader: () => ({ id: "s1", timestamp: new Date().toISOString(), cwd: "/data/u1/alpha" }),
      getEntries: () => [customEntry("zebra secret")],
    };

    const on = new DatabaseManager(root, { userMessageCustomTypes: ["example.input"] });
    try { indexCurrentSession(on, snapshot); } finally { on.close(); }
    const off = new DatabaseManager(root + "-off");
    try { indexCurrentSession(off, snapshot); } finally { off.close(); }

    const readOn = new DatabaseManager(root);
    try {
      const rows = readOn.getDb().prepare("SELECT content, custom_type FROM messages").all() as Array<{ content: string; custom_type: string | null }>;
      assert.equal(rows.length, 1);
      assert.match(rows[0].content, /zebra secret/);
      assert.equal(rows[0].custom_type, "example.input");
    } finally { readOn.close(); }

    const readOff = new DatabaseManager(root + "-off");
    try {
      const n = (readOff.getDb().prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
      assert.equal(n, 0, "without the type option the custom entry is not a message");
    } finally { readOff.close(); }
  });
});
