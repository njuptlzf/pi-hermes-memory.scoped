import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * docs-sync guard — fork-side version drift cannot be caught by exhaustive
 * reading, so the invariants that are checkable *within a single commit* are
 * machine-enforced here. Shape ported from the host repo's
 * `docs-boundary.test.ts` rules ④/⑤ (`agentchat-plugin-wiring`): every
 * current-state version claim in the fork's own docs must reconcile against
 * the single source of truth, or CI fails — no human can audit every doc, and
 * a stale "current tag" line is worse than none (it mis-prioritizes the next
 * session's reading of the tracker).
 *
 * The病灶 this pins, observed 2026-11-30: after `v0.12.0-scoped.2` shipped
 * (PR #66), `docs/fork/TASKS.md` still said "verified 2026-11-23 / tag
 * `v0.12.0-scoped.1`" and #12/#18/#23 still read "待 release" — the header had
 * drifted a full release behind. Rules ② (tag) and ③ (待-release) below turn
 * that class of drift red on the commit that causes it.
 *
 * What is NOT machine-checked here, by design: the npm `latest`/`next`
 * dist-tags are *external registry* state, and the fork's release flow bumps
 * `package.json` before promoting `latest` by hand (PUBLISHING.md), so a same-
 * commit test cannot see them. Those belong to the release checklist as a
 * verification step (`npm view ... dist-tags`), not a code assertion — see
 * docs/PUBLISHING.md §Fork release checklist. The rule below deliberately
 * skips the "Official npm state" line.
 */

const REPO = path.resolve(import.meta.dirname, "../..");
const read = (rel: string): string => readFileSync(path.join(REPO, rel), "utf8");

// A fork-line version: `<base>-scoped.N` (e.g. 0.12.0-scoped.2). Upstream-only
// or plain release versions are not the fork line and are matched loosely.
const FORK_VERSION_RE = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/;
const SCOPED_VERSION_RE = /\d+\.\d+\.\d+-scoped\.\d+/;

function packageVersion(): string {
  const pkg = JSON.parse(read("package.json"));
  assert.ok(typeof pkg.version === "string", "package.json 缺 version");
  return pkg.version;
}

function providerVersion(): string {
  const src = read("src/scoped/provider.ts");
  const m = src.match(/export const PROVIDER_VERSION\s*=\s*"([^"]+)"/);
  assert.ok(m, "src/scoped/provider.ts 缺 PROVIDER_VERSION 锚点");
  return m[1]!;
}

/** Topmost CHANGELOG section that is an actual release (skip `[Unreleased]`). */
function changelogTopVersion(): string | null {
  const lines = read("CHANGELOG.md").split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^## \[([^\]]+)\]/);
    if (!m) continue;
    if (m[1]!.toLowerCase() === "unreleased") continue;
    return m[1]!;
  }
  return null;
}

/** `Current fork tag: \`v0.x.y-scoped.z\`` in the tracker. */
function tasksCurrentTag(): string | null {
  const text = read("docs/fork/TASKS.md");
  const m = text.match(/Current fork tag:\s*`v([^`]+)`/);
  return m ? m[1]! : null;
}

// --- rule ①: package.json version === PROVIDER_VERSION ---
test("规则①：package.json 与 PROVIDER_VERSION 同版本（发布须一起改）", () => {
  const pv = packageVersion();
  const prov = providerVersion();
  assert.equal(
    prov,
    pv,
    `PROVIDER_VERSION「${prov}」≠ package.json「${pv}」——AGENTS.md §Releasing 要求 bump 同步 src/scoped/provider.ts`,
  );
});

// --- rule ②: CHANGELOG topmost released version === package.json version ---
test("规则②：CHANGELOG 最新版本节与 package.json 对账（防 bump 未补日志 / 日志超前）", () => {
  const pv = packageVersion();
  const top = changelogTopVersion();
  assert.ok(top, "CHANGELOG 无任何版本节");
  // Only fork-line claims are enforced this strictly; a released upstream base
  // (0.12.0) may be the top when the current package is a bare upstream build.
  if (SCOPED_VERSION_RE.test(pv) && SCOPED_VERSION_RE.test(top)) {
    assert.equal(
      top,
      pv,
      `CHANGELOG 顶节「${top}」≠ package.json「${pv}」——发布前须在 CHANGELOG 落一节，或这是跨基线的错误续号`,
    );
  }
});

// --- rule ③: TASKS.md "Current fork tag" matches package.json (v-prefix) ---
test("规则③：TASKS.md 头部 Current fork tag 与 package.json 对账（防头部漂移）", () => {
  const pv = packageVersion();
  const tag = tasksCurrentTag();
  assert.ok(tag, 'TASKS.md 缺 "Current fork tag: `v…`" 锚点');
  assert.equal(
    tag,
    pv,
    `TASKS.md 头部 tag「v${tag}」≠ package.json「${pv}」——头部现状落后/超前于实际版本，正是本次修复的漂移。发布后把头部 tag 更新为 v${pv}`,
  );
});

// --- rule ④: no dangling "待 release" for the already-shipped line ---
// A "待 release" marker means work landed on `main` but its release section is
// not cut yet — legitimate. It becomes a defect when the same tracker ALSO
// claims the tag already contains that release. Guard the narrow, checkable
// contradiction: if package.json's fork-line version has a CHANGELOG section
// (i.e. that version is released), the tracker must not still say the current
// tag is a *lower* fork line while carrying "待 release" — but the precise
// per-row release version lives in prose we cannot machine-parse reliably, so
// this rule instead asserts the tracker's npm-state line is NOT older-dated
// than the release the header claims. Concretely: the "verified" date and the
// header must be internally consistent about which tag is current.
test("规则④：TASKS.md 头部自洽——verified 日期行引用的 tag 与 Current fork tag 一致", () => {
  const text = read("docs/fork/TASKS.md");
  const tag = tasksCurrentTag();
  assert.ok(tag, "缺 Current fork tag");
  // Any explicit `vX-scoped.Y` inside the first 20 lines (the status header)
  // must equal the current tag; a stale `v0.12.0-scoped.1` there while the tag
  // line says `.2` is exactly the 2026-11-30 drift.
  const header = text.split(/\r?\n/).slice(0, 22).join("\n");
  const stale: string[] = [];
  for (const m of header.matchAll(/`v(\d+\.\d+\.\d+-scoped\.\d+)`/g)) {
    if (m[1] !== tag) stale.push(m[1]!);
  }
  assert.deepEqual(
    [...new Set(stale)],
    [],
    `TASKS.md 头部引用了非当前 tag：${[...new Set(stale)].join(", ")}（当前 v${tag}）——更新头部状态时把 tag 与 "Status verified" 行一起改`,
  );
});

// --- rule ⑤: summary prose must not contradict the verdict table ---
// The assessment summary paragraph ("remaining 延后 rows are …") restates what
// the per-row verdict table already says. When a row flips to 已发布/已实现,
// hand-updated prose is exactly where the contradiction appears (observed
// 2026-11-30: #12/#18 shipped in 0.11.0-scoped.10 but the summary still listed
// them as 延后). This IS checkable in one commit — both sides live in the same
// file — so it gets gated, unlike external host-repo state (see checklist note).
test("规则⑤：TASKS.md 总结段的 延后 行号集合与逐行判定表一致（防叙述矛盾）", () => {
  const text = read("docs/fork/TASKS.md");
  const lines = text.split(/\r?\n/);

  // Merged backlog rows: `| N | Status | Candidate | …`. The Status cell is
  // the single authority (the old separate verdict table was folded in on
  // 2026-12-09). Classify by the first state word so a prose cell can mention
  // an old 延后 verdict without being mistaken for the current state.
  const released = new Set<number>();
  const deferred = new Set<number>();
  for (const line of lines) {
    const m = line.match(/^\|\s*(\d+)\s*\|\s*([^|]+)\|/);
    if (!m) continue;
    const n = Number(m[1]);
    const status = m[2]!;
    const first = status.match(/(已发布|已实现|DONE|延后|不做)/)?.[1];
    if (first === undefined) continue;
    if (/^(已发布|已实现|DONE)/.test(first)) released.add(n);
    else if (first === "延后") deferred.add(n);
  }
  assert.ok(released.size > 0, "Status 列解析失败——规则⑤空转即失效"); // deferred can be empty after all 延后 rows are wired (2026-12-19).

  // Summary paragraph: the sentence(s) starting at "remaining 延后 rows are".
  const start = lines.findIndex((l) => /remaining 延后 rows are/.test(l));
  assert.ok(start >= 0, 'TASKS.md 缺 "remaining 延后 rows are" 总结锚点——总结段被删/改写时须同步本守卫');
  // Collect from the anchor to the first sentence boundary (". " or "." at
  // end-of-line). Using a line-ending period was too greedy: it swallowed the
  // following sentences, whose #N references (#12/#18 leaving the set, #8's
  // two PRs) then looked like they were still in the 延后 enumeration.
  const fromAnchor = text.slice(text.indexOf("remaining 延后 rows are"));
  const summary = fromAnchor.split(/\.\s|\.(?:\r?\n)/)[0] ?? "";
  const listed = new Set<number>();
  // Only row numbers in the "rows are …" enumeration (before the first
  // explanatory parenthesis / em-dash clause about #4's tails).
  // The enumeration always ends at the em-dash before the explanatory clause
  // (both the drifted text "#11, #12, #18 — six numbered…" and the fixed text
  // "and #4 — four rows…" share this shape). Splitting on any earlier keyword
  // would truncate the list and silently stop the rule from seeing rows.
  const enumPart = summary.split("—")[0] ?? "";
  for (const m of enumPart.matchAll(/#(\d+)/g)) listed.add(Number(m[1]));

  // Direction 1 (the original rule): the summary must not claim a released
  // row is still deferred.
  const contradiction = [...listed].filter((n) => released.has(n));
  assert.deepEqual(
    contradiction,
    [],
    `总结段把已落地的行仍列为 延后：${contradiction.map((n) => "#" + n).join(", ")}——逐行判定表为准，修总结段（或表本身改错了）`,
  );
  // Direction 2 (the missing half): every deferred row must appear in the
  // summary. Without this, adding a new 延后 row (e.g. #26 from upstream #326)
  // leaves the summary silently stale and the rule still passes. This is the
  // exact drift the rule exists to prevent — it was only checking one way.
  const missing = [...deferred].filter((n) => !listed.has(n));
  assert.deepEqual(
    missing,
    [],
    `总结段漏列延后行：${missing.map((n) => "#" + n).join(", ")}——判定表为准，把新延后行加进 "remaining 延后 rows are" 那句`,
  );
});

// --- rules ⑥⑦⑧: the documentation architecture (AGENTS.md §Documentation
// architecture) says TASKS.md is the only writer of status; the index and the
// CAP records only carry pointers. Without a guard, a pointer can rot into a
// second source of truth and the reader gets two answers again — the exact
// defect the refactor in #85 set out to remove. These rules are checkable in
// one commit (all three files live here), so CI gates them.
//
// Shared parsers. Backlog row numbers come from the numbered table under
// `## Backlog` in TASKS.md; verdict words come from the separate verdict table
// (`| N | 延后 | reason |`). The backlog table's second column is a capability
// name, not a verdict, so matching the verdict shape keeps the two apart.
function backlogRowNumbers(tasksText: string): Set<number> {
  const start = tasksText.indexOf("## Backlog");
  const end = tasksText.indexOf("## Upstream sync review", start);
  assert.ok(start >= 0 && end > start, "TASKS.md 缺 Backlog 节锚点——规则⑥空转即失效");
  const rows = new Set<number>();
  for (const line of tasksText.slice(start, end).split(/\r?\n/)) {
    const m = line.match(/^\|\s*(\d+)\s*\|/);
    if (m) rows.add(Number(m[1]));
  }
  assert.ok(rows.size >= 20, `Backlog 行号解析异常（仅 ${rows.size} 行）——守卫不可用`);
  return rows;
}

/**
 * State words per backlog row, read from the dedicated Status column of the
 * single merged table (the authority). The old shape had state scattered in
 * prose and a separate verdict table; both were collapsed 2026-12-09 so there
 * is exactly one cell to trust. A Set per row is kept because #4 legitimately
 * carries two not-wired capabilities (延后 session_files + 不做 ephemeral prune)
 * under one backlog number — its Status cell records that as "延后 / 不做".
 */
// minRows guards against the parser silently returning nothing; it is NOT a
// target for how many rows stay unwired. Rows legitimately leave this set as
// capabilities get wired (2026-12-15: six commands landed, 11 → 7), so the
// floor is "enough rows to prove the parse works", not a historical count.
function backlogStates(tasksText: string, minRows = 4): Map<number, Set<string>> {
  const start = tasksText.indexOf("## Backlog");
  const end = tasksText.indexOf("## Upstream sync review", start);
  assert.ok(start >= 0 && end > start, "TASKS.md 缺 Backlog 节锚点——规则⑦空转即失效");
  const out = new Map<number, Set<string>>();
  for (const line of tasksText.slice(start, end).split(/\r?\n/)) {
    // `| N | STATUS | Candidate | …` — the second cell is the authority.
    const m = line.match(/^\|\s*(\d+)\s*\|\s*([^|]*?)\s*\|/);
    if (!m) continue;
    const states = new Set<string>();
    for (const word of ["延后", "不做"]) if (m[2]!.includes(word)) states.add(word);
    if (states.size) out.set(Number(m[1]), states);
  }
  assert.ok(out.size >= minRows, `Backlog Status 列解析异常（仅 ${out.size} 行）——守卫不可用`);
  return out;
}

/** Extracts every #N from pointer shapes like `→ TASKS #3/#4` or `TASKS #26 (延后)`. */
function pointerRows(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/TASKS\s+((?:#\d+)(?:\/#\d+)*)/g)) {
    for (const n of m[1]!.matchAll(/#(\d+)/g)) out.push(Number(n[1]));
  }
  return out;
}

test("规则⑥：索引里每个 TASKS #NN 指针都指向真实存在的 backlog 行", () => {
  const index = read("docs/fork/CAPABILITY-INDEX.md");
  const rows = backlogRowNumbers(read("docs/fork/TASKS.md"));
  const refs = [...new Set(pointerRows(index))];
  assert.ok(refs.length >= 10, "索引指针解析失败——规则⑥空转即失效");
  const dangling = refs.filter((n) => !rows.has(n));
  assert.deepEqual(
    dangling,
    [],
    `索引指向不存在的 backlog 行：${dangling.map((n) => "#" + n).join(", ")}——行号写错或行被删，改索引指针（权威是 TASKS）`,
  );
});

test("规则⑦：索引 Not wired 清单的状态词与 TASKS 逐行判定一致", () => {
  const index = read("docs/fork/CAPABILITY-INDEX.md");
  const tasks = read("docs/fork/TASKS.md");
  const start = index.indexOf("## Not wired");
  const end = index.indexOf("## What each record", start);
  assert.ok(start >= 0 && end > start, "索引缺 Not wired 节锚点——规则⑦空转即失效");
  const states = backlogStates(tasks);

  const mismatches: string[] = [];
  let checked = 0;
  for (const line of index.slice(start, end).split(/\r?\n/)) {
    const m = line.match(/^\|[^|]*\|\s*#(\d+)\s*\|\s*(延后|不做)\s*\|/);
    if (!m) continue;
    checked++;
    const row = Number(m[1]);
    const claimed = m[2]!;
    const actual = states.get(row);
    assert.ok(actual, `Not wired 清单 #${row} 在 TASKS backlog 表里没有 延后/不做 状态词`);
    // Mixed rows (#4) legitimately carry several states — check that the
    // index's claim is among them, not that it is the only one.
    if (!actual.has(claimed)) {
      mismatches.push(`#${row}: 索引=${claimed}, TASKS=${[...actual].join("/")}`);
    }
  }
  // Same self-check rule as backlogStates: the floor proves the list parsed, it
  // is not a target. Wiring rows removes them from this checklist (12 → 8 on
  // 2026-12-15 when six commands landed; 5 → 4 on 2026-12-19 when #4/#26 landed).
  assert.ok(checked >= 4, `Not wired 清单解析异常（仅 ${checked} 行）——守卫不可用`);
  assert.deepEqual(
    mismatches,
    [],
    `索引状态词与 TASKS backlog 表矛盾：${mismatches.join("; ")}——backlog 行是权威，改索引`,
  );
});

test("规则⑧：每个 CAP 记录的 Verdict 指针与索引指向同一 backlog 行", () => {
  const index = read("docs/fork/CAPABILITY-INDEX.md");
  const capDir = path.join(REPO, "docs/fork/capability");

  // Index main table: `| ... | [CAP-NN](...) | POINTER | ... |`.
  const indexed = new Map<string, number[]>();
  for (const line of index.split(/\r?\n/)) {
    const m = line.match(/^\|.*?\[(CAP-\d+)\]\([^)]*\)\s*\|\s*([^|]*)\|/);
    if (!m) continue;
    indexed.set(m[1]!, pointerRows(m[2]!));
  }
  assert.ok(indexed.size >= 40, `索引 CAP 行解析异常（仅 ${indexed.size} 行）——守卫不可用`);

  // CAP-00 is the template, not a capability record — its Verdict cell is
  // explanatory prose ("→ TASKS #NN" as a placeholder), not a real pointer.
  const files = readdirSync(capDir).filter((f) => /^CAP-0[1-9]\d*.*\.md$/.test(f));
  const mismatches: string[] = [];
  for (const file of files) {
    const id = file.match(/CAP-\d+/)![0];
    const expected = indexed.get(id);
    assert.ok(expected, `CAP 记录 ${id} 不在索引表里——新增记录必须先加入索引`);
    const text = readFileSync(path.join(capDir, file), "utf8");
    const line = text.match(/^\|\s*\*\*Verdict\*\*\s*\|\s*([^|]*)\|/m);
    assert.ok(line, `${file} 缺 **Verdict** 指针行——模板要求每个记录都有`);
    const actual = pointerRows(line[1]!);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      mismatches.push(`${id}: 索引=${expected.join(",") || "wired"}, 记录=${actual.join(",") || "wired"}`);
    }
  }
  assert.deepEqual(
    mismatches,
    [],
    `CAP Verdict 指针与索引不一致：${mismatches.join("; ")}——两边都只是指针，改到与 TASKS 行一致`,
  );
});

// --- rule ⑨: a shipped row must not still read like an unwired one ---
// The backlog's "Scoped today / known constraint" cell recorded the gap at
// assessment time. When the capability later ships, the Status flips but the
// cell is easy to forget — #1 kept "not mounted; hasSkills:false" for a whole
// release, and #5/#8 did the same. Rules ⑤/⑦ only gate the Status column, so
// this contradiction passed CI and only confused human readers.
//
// The check is deliberately ONE-WAY, so real history survives: a shipped row
// may keep the pre-wiring wording as long as it is marked as historical
// ("接线前" / "before wiring" / a date). Unmarked stale wording is the defect.
test("规则⑨：已发布/已实现行的描述列不得残留未标注历史的「未接」措辞", () => {
  const text = read("docs/fork/TASKS.md");
  const start = text.indexOf("## Backlog");
  const end = text.indexOf("## Upstream sync review", start);
  assert.ok(start >= 0 && end > start, "TASKS.md 缺 Backlog 节锚点——规则⑨空转即失效");

  // Wording that only makes sense before the capability is mounted upstream.
  const STALE = [
    "not mounted", "not wired", "no store", "no prompt block",
    "hasSkills:false", "has no effect", "no discovery handler",
    "no write surface",
    // Added 2026-12-15: #11 sat at 已发布 while its cell still said
    // "not registered" — exactly the shape this rule exists to catch.
    "not registered",
  ];
  // A cell carrying any of these is explicitly telling the reader it is history.
  const HISTORICAL = /接线前|接线后|before wiring|as of 20\d\d-|历史|原缺口|was:/i;

  const offenders: string[] = [];
  let shipped = 0;
  for (const line of text.slice(start, end).split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 7) continue;
    const id = Number(cells[1]);
    if (!Number.isFinite(id)) continue;
    const status = cells[2]!;
    if (!/已发布|已实现/.test(status)) continue;
    shipped++;
    const desc = cells[5] ?? "";
    const hit = STALE.filter((w) => desc.toLowerCase().includes(w.toLowerCase()));
    if (hit.length && !HISTORICAL.test(desc)) {
      offenders.push(`#${id} (${status}) 含「${hit.join("/")}」且未标注历史`);
    }
  }
  assert.ok(shipped >= 5, `已发布/已实现行解析异常（仅 ${shipped} 行）——守卫不可用`);
  assert.deepEqual(
    offenders,
    [],
    `已上线行的描述列仍像没接：${offenders.join("; ")}——改成「现状: …」或把旧文本标为「接线前(日期)」`,
  );
});

// --- rule ⑩: a 可接 row must say HOW to wire it, and a split row must list every side ---
// WIRING-CONTRACT.md §3.3 rule 6 makes a verdict of 可接 meaningful: it claims
// the capability is expressible in the tenant model, so the row has to carry the
// wiring site. Without this rule 可接 is a label with no obligation attached —
// the same failure mode as the 不做 that hid #2's expressible half.
//
// 2026-12-17: the split obligation used to be gated on the *Status* cell only, so
// #14 — split by nature, verdict 延后, marker in the capability cell — was skipped
// entirely and its "both sides named" check never ran (that row was correct by
// hand; nothing would have caught it otherwise). A split claim is now recognised
// wherever it is declared: the Status cell, the capability cell, or the bold
// `**split**` marker anywhere in the row. Prose that merely says "split" — #7's
// "ask to split one tenant's memory by project" — is not a claim.
const SPLIT_MARKER = /\*\*split\*\*/i;

function declaresSplit(cells: string[], line: string): boolean {
  return SPLIT_MARKER.test(line) || /\bsplit\b/i.test(cells[2] ?? "") || /\bsplit\b/i.test(cells[3] ?? "");
}

/**
 * Rule ⑩'s obligation, as one auditable unit so the self-check below exercises
 * the real predicate instead of a copy of it. `audited` false = the row makes no
 * claim this rule governs.
 */
function auditSplitRow(line: string): { audited: boolean; offences: string[] } {
  const cells = line.split("|").map((c) => c.trim());
  if (cells.length < 7) return { audited: false, offences: [] };
  const id = Number(cells[1]);
  if (!Number.isFinite(id)) return { audited: false, offences: [] };
  const status = cells[2] ?? "";
  const split = declaresSplit(cells, line);
  if (!/可接/.test(status) && !split) return { audited: false, offences: [] };
  const desc = (cells[5] ?? "") + " " + (cells[6] ?? "");
  const offences: string[] = [];
  // A wiring site is a concrete pointer — a `file.ts:NNN` locator or an explicit
  // symbol to call. Prose like "it is possible" does not count.
  const hasSite = /`[^`]+\.ts:\d+`|`pi\.on\(|`entry\.ts`|`[a-zA-Z]+\.ts`/.test(desc);
  if (!hasSite) offences.push(`#${id} 标了「${status || "split"}」但描述里没有接线点`);
  // A split row must name both sides, otherwise the reader cannot tell which half
  // is which (the exact ambiguity that let #2 sit as 不做 for a release).
  if (split && !(/不做/.test(desc) && /现状|可接|applicable/.test(desc))) {
    offences.push(`#${id} 标了 split 但没有逐子面写清两边的结论`);
  }
  return { audited: true, offences };
}

test("规则⑩：可接行的描述列必须给出接线点，split 行必须逐子面列出结论", () => {
  const text = read("docs/fork/TASKS.md");
  const start = text.indexOf("## Backlog");
  const end = text.indexOf("## Upstream sync review", start);
  assert.ok(start >= 0 && end > start, "TASKS.md 缺 Backlog 节锚点——规则⑩空转即失效");

  const offenders: string[] = [];
  let audited = 0;
  for (const line of text.slice(start, end).split(/\r?\n/)) {
    const { audited: hit, offences } = auditSplitRow(line);
    if (!hit) continue;
    audited++;
    offenders.push(...offences);
  }
  // #2 (可接) and #14 (延后 + **split**) both exercise this rule today, so the
  // floor is 2; it is a proof-the-parse-works count, not a target.
  assert.ok(audited >= 2, `可接/split 行解析异常（${audited} 行）——守卫不可用`);
  assert.deepEqual(
    offenders,
    [],
    `可接行缺少可判定信息：${offenders.join("; ")}——写明接线点（file:line）或逐子面结论`,
  );
});

test("守卫自检：规则⑩ 抓得到标了 split 的延后行，也放过普通延后行", () => {
  // The 2026-12-17 gap: a 延后 row whose split marker sits in the capability
  // cell used to skip both obligations. This row shape must now be caught.
  const undeclared = "| 99 | 延后 | `/memory-x` (**split**) | list | 现状: 未接 | blocked-by #1 — 只有一边 |";
  const bad = auditSplitRow(undeclared);
  assert.ok(bad.audited, "标了 **split** 的 延后 行必须进入规则⑩ 的检查范围");
  assert.ok(bad.offences.length >= 1, "缺接线点/缺逐子面结论的 split 行必须被报出来");

  const declared =
    "| 98 | 延后 | `/memory-y` (**split**) | list | 现状: 未接，缺 writer | **split, blocked-by #1** — A 面 现状: 可接 `entry.ts:536`；B 面 不做 |";
  const good = auditSplitRow(declared);
  assert.ok(good.audited && good.offences.length === 0, "写全两面的 split 行必须放过");

  // Prose-only "split" (#7's real wording) is not a claim and must not gate.
  const plain =
    "| 97 | 延后 | Project memory layer | cwd binding | 现状: not wired | **idle** — 真用户要求时 split 一个租户的记忆 |";
  assert.equal(auditSplitRow(plain).audited, false, "正文里出现 split 一词不构成 split 声明");
});

// --- rule ⑪: the registration-surface inventory must not drift from source or TASKS ---
// REGISTRATION-SURFACE.md is the answer to "what does upstream expose, and where
// does each line land in the fork". It is only useful if its file:line anchors
// still exist and its verdicts still agree with TASKS — otherwise it becomes a
// third opinion, exactly what the one-authority rule forbids.
test("规则⑪：注册面清单的锚点存在，状态词与 TASKS 不矛盾", () => {
  const surface = read("docs/fork/REGISTRATION-SURFACE.md");
  const tasks = read("docs/fork/TASKS.md");

  // 1. Every `index.ts:NN` anchor must point at a real line in the file.
  const upstreamLines = read("src/index.ts").split(/\r?\n/).length;
  const anchors = [...surface.matchAll(/index\.ts:(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(anchors.length >= 10, `注册面清单锚点太少（${anchors.length}）——守卫不可用`);
  const outOfRange = [...new Set(anchors)].filter((n) => n < 1 || n > upstreamLines);
  assert.deepEqual(outOfRange, [], `清单引用了 index.ts 之外的行号：${outOfRange.join(",")}`);

  // 2. Every `entry.ts:NN` anchor likewise (scoped side).
  const entryLines = read("src/scoped/entry.ts").split(/\r?\n/).length;
  const entryAnchors = [...surface.matchAll(/entry\.ts:(\d+)/g)].map((m) => Number(m[1]));
  const entryBad = [...new Set(entryAnchors)].filter((n) => n < 1 || n > entryLines);
  assert.deepEqual(entryBad, [], `清单引用了 entry.ts 之外的行号：${entryBad.join(",")}`);

  // 3. An anchor must actually contain a registration when it claims to. Spot-check
  //    the two most load-bearing ones so a bulk line shift cannot pass silently.
  const up = read("src/index.ts").split(/\r?\n/);
  assert.match(up[143] ?? "", /resources_discover/, "index.ts:144 应仍是 resources_discover");
  assert.match(up[378] ?? "", /session_start/, "index.ts:379 应仍是 session_start");

  // 4. Status words in the inventory must agree with the TASKS row it names.
  const rowStatus = new Map<number, string>();
  const start = tasks.indexOf("## Backlog");
  const end = tasks.indexOf("## Upstream sync review", start);
  for (const line of tasks.slice(start, end).split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 4 || !Number.isFinite(Number(cells[1]))) continue;
    rowStatus.set(Number(cells[1]), cells[2]!);
  }
  const mismatches: string[] = [];
  // Inventory cells look like `**不做**（#10）` / `**可接**（TASKS #2 …）`.
  for (const m of surface.matchAll(/\*\*(不做|可接|已接)\*\*[^|\n]*?TASKS #(\d+)/g)) {
    const [, claim, idText] = m;
    const id = Number(idText);
    const actual = rowStatus.get(id);
    assert.ok(actual, `注册面清单引用了不存在的 TASKS 行 #${id}`);
    if (claim === "已接" && !/已发布|已实现/.test(actual)) {
      mismatches.push(`#${id}: 清单=已接, TASKS=${actual}`);
    }
    if (claim === "可接" && !/可接|split/.test(actual)) {
      mismatches.push(`#${id}: 清单=可接, TASKS=${actual}`);
    }
    if (claim === "不做" && !/不做/.test(actual)) {
      mismatches.push(`#${id}: 清单=不做, TASKS=${actual}`);
    }
  }
  assert.deepEqual(mismatches, [], `注册面清单与 TASKS 矛盾：${mismatches.join("; ")}`);
});

// --- rule ⑫: a 不做 row must carry one of the five reason classes ---
// The reason taxonomy lives in wiring-verdict.md §A precisely so a row cannot
// say "不做" with a hand-wave. Eight CAP records once repeated "inert in rpc"
// as if it were a forced constraint; verification showed dispatch works in
// every mode and the real reason was per-row. Without this rule the same
// unverified phrase can be reintroduced by the next edit.
test("规则⑫：非 wired 行须标注新七分类之一，且禁止未经证实的「rpc inert」", () => {
  const text = read("docs/fork/TASKS.md");
  const start = text.indexOf("## Backlog");
  const end = text.indexOf("## Upstream sync review", start);
  assert.ok(start >= 0 && end > start, "TASKS.md 缺 Backlog 锚点——规则⑫空转即失效");

  // Classes come from wiring-verdict.md §A Step 1. "blocked-by #N" carries a
  // number, so match the prefix rather than a bare word.
  const CLASSES = [
    "not-applicable",
    "forbidden",
    "blocked-by",
    "redundant",
    "idle",
    "additive",
  ];
  const offenders: string[] = [];
  let judged = 0;

  for (const line of text.slice(start, end).split(/\r?\n/)) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 7 || !Number.isFinite(Number(cells[1]))) continue;
    const id = Number(cells[1]);
    if (!/不做|延后/.test(cells[2]!)) continue;
    judged++;
    const analyse = cells[6] ?? "";
    if (!CLASSES.some((c) => analyse.includes(c))) {
      offenders.push(`#${id} 标了「${cells[2]}」但没有七分类理由`);
    }
    if (/inert in rpc|inert rpc command|no-op in rpc|rpc mode.*no-op/i.test(analyse)) {
      offenders.push(`#${id} 仍用未经证实的「rpc inert」作为理由`);
    }
  }

  assert.ok(judged >= 4, `不做/延后行解析异常（${judged} 行）——守卫不可用`);
  assert.deepEqual(offenders, [], `判定理由不合格：${offenders.join("; ")}`);

  // The taxonomy must stay defined in one place, with all six names.
  const verdict = read("skills/memory-wiring-design/wiring-verdict.md");
  for (const c of CLASSES) {
    assert.ok(
      verdict.includes(`**${c}`),
      `wiring-verdict.md §A 缺少分类 ${c}——分类定义必须集中在这里`,
    );
  }
});

// --- self-check: the guard itself catches drift (agent-chat rule ④⑤ pattern) ---
test("守卫自检：版本锚点匹配器真的抓得到漂移，正常文本要放过", () => {
  // A stale provider line must parse.
  const staleSrc = 'export const PROVIDER_VERSION = "0.1.0-scoped.9";';
  assert.equal(staleSrc.match(/PROVIDER_VERSION\s*=\s*"([^"]+)"/)?.[1], "0.1.0-scoped.9");
  // Changelog topmost skips Unreleased and returns the first real section.
  const md = "# Changelog\n\n## [Unreleased]\n\n## [9.9.9-scoped.9] - 2026-01-01\n";
  const lines = md.split(/\r?\n/);
  let top: string | null = null;
  for (const line of lines) {
    const m = line.match(/^## \[([^\]]+)\]/);
    if (!m) continue;
    if (m[1]!.toLowerCase() === "unreleased") continue;
    top = m[1]!;
    break;
  }
  assert.equal(top, "9.9.9-scoped.9", "Unreleased 须跳过");
  // Header tag matcher grabs scoped tags and ignores a bare `v0.12.0`.
  const hdr = 'tag: `v0.12.0-scoped.1` and base `v0.12.0`';
  const scoped = [...hdr.matchAll(/`v(\d+\.\d+\.\d+-scoped\.\d+)`/g)].map((m) => m[1]);
  assert.deepEqual(scoped, ["0.12.0-scoped.1"], "只匹配 fork 线，纯 upstream 版本不掺和");
  // Files the guard reads must all exist (anchor survival).
  for (const f of [
    "package.json", "src/scoped/provider.ts", "CHANGELOG.md", "docs/fork/TASKS.md",
    "docs/fork/CAPABILITY-INDEX.md", "docs/fork/capability/CAP-45-custom-message-types.md",
  ]) {
    assert.ok(existsSync(path.join(REPO, f)), `对账锚点文件缺失：${f}`);
  }
});

test("守卫自检：指针解析器真的抓得到悬空行号与状态漂移", () => {
  // pointerRows handles the three shapes actually used by the docs:
  // a single row, a `TASKS #3/#4` pair, and a bolded pointer with a state tag.
  assert.deepEqual(pointerRows("→ TASKS #3"), [3]);
  assert.deepEqual(pointerRows("→ TASKS #3/#4"), [3, 4]);
  assert.deepEqual(pointerRows("**→ TASKS #26** (延后)"), [26]);
  assert.deepEqual(pointerRows("— (wired)"), [], "wired 无行号，不可误报");
  // A dangling reference is detected, not silently skipped by an empty parse.
  const rows = new Set([1, 2, 3]);
  const dangling = pointerRows("→ TASKS #999").filter((n) => !rows.has(n));
  assert.deepEqual(dangling, [999], "悬空指针必须被抓到");
  // Mixed rows (#4) keep both state words; losing one was a real bug found
  // while writing rule ⑦ (Map overwrite, not Set merge).
  const tasks = [
    "## Backlog",
    "| # | Status | Candidate | note |",
    "| 4 | 延后 / 不做 | Mixed capability | note |",
    "| 26 | 延后 | Single state | note |",
    "## Upstream sync review",
  ].join("\n");
  const states = backlogStates(tasks, 1);
  assert.deepEqual([...states.get(4)!].sort(), ["不做", "延后"], "同一行的两种状态都要保留");
  assert.deepEqual([...states.get(26)!], ["延后"], "单一状态照常解析");
});

test("守卫自检：规则⑨既能抓到纯陈旧文本，也放过标注了历史的旧文本", () => {
  // Mirror rule ⑨'s classifier exactly; keep the two lists in one place so a
  // future wording change does not silently desync the self-check.
  const STALE = ["not mounted", "not wired", "no store", "no prompt block",
    "hasSkills:false", "has no effect", "no discovery handler", "no write surface"];
  const HISTORICAL = /接线前|接线后|before wiring|as of 20\d\d-|历史|原缺口|was:/i;
  const stale = (desc: string): boolean => {
    const hit = STALE.some((w) => desc.toLowerCase().includes(w.toLowerCase()));
    return hit && !HISTORICAL.test(desc);
  };
  // Pure stale text is caught.
  assert.equal(stale("not mounted; hasSkills:false"), true, "无标注的陈旧文本必须红");
  // Historical marking makes it acceptable — this is why the rule is one-way.
  assert.equal(stale("接线前(2026-11-21): not mounted. 现状: mounted"), false, "标注历史后应放过");
  assert.equal(stale("was: not wired; now wired"), false, "was: 也应识别为历史");
  // A shipped row that simply describes the current wiring passes.
  assert.equal(stale("mounted at `entry.ts:436`, gated by `skillsEnabled`"), false, "纯现状描述不该误报");
});
