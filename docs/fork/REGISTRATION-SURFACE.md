# REGISTRATION-SURFACE — 上游注册面的全量清单

> **这是什么。** 上游没有 feature manifest：`package.json` 只声明 npm 入口
> （`src/index.ts` / `src/scoped/*`），不声明"我有哪些能力"。因此功能面的唯一
> 可枚举定义是**上游入口文件里的注册语句及其 handler 内部的副作用调用**。
> 本文件把这份清单逐条列出，为每一条注明 scoped 侧的对应位置与判定，使
> "上游有什么 / fork 接了没有 / 为什么"可以逐行核对，而不是靠回忆。
>
> **权威关系。** 状态以 `TASKS.md` 为准（本文件的 Status 列是它的投影）；
> 实现细节在 `capability/CAP-NN-*.md`；本文件只做**枚举与定位**，不裁决。
> 规则文本见 `WIRING-CONTRACT.md` §3.3。
>
> **核对方式。** `npm run upstream:check:ci` 之外，可用
> `npx tsx --test tests/fork/docs-sync.test.ts` 的规则⑪校验本文件与
> `TASKS.md` 不矛盾（行号存在、状态一致）。

## 术语（2026-12-12 固定）

| 术语 | 含义 |
|---|---|
| **注册语句** | `pi.on("<event>", …)` / `pi.registerTool(…)` / `pi.registerCommand(…)`，或调用上游的 `register*Tool` / `register*Command` 安装器 |
| **注册调用点** | 一条注册语句或一次副作用调用**具体所在的 file:line**；可以是顶层，也可以在某个 handler 内部 |
| **功能面** | 上述全部调用点的集合 —— 就是"上游有什么"的完整答案 |
| **候选** | 功能面中 scoped **尚未接线**的那些（= 功能面 − 已接），落在 `TASKS.md` backlog |
| **不开启** | fork **不是删除上游代码**：`src/index.ts` 一行不改，`src/scoped/entry.ts` 另写一份 handler；"不接线"= 在 scoped 对应位置**不写**那次调用 |

## 上游注册面全量（`src/index.ts`，2026-12-20 按 v0.13.1 实测重锚）

### A. 事件订阅（`pi.on`）

| # | 上游调用点 | 事件 | 作用 | scoped 对应 | 状态 |
|---|---|---|---|---|---|
| A1 | `index.ts:144` | `resources_discover` | 向 Pi 运行时公布技能根（`{skillPaths}`） | `entry.ts:675` **`pi.on("resources_discover")`**（`skillsEnabled` 门控） | **已接**（TASKS #2 discovery 半边） |
| A2 | `index.ts:379` | `session_start` | 启动引导：读盘、刷新项目上下文、技能迁移/建目录 | `entry.ts:683-688` `await ready` + policy-only 溢出扫描（见 A2c） | 已接（就绪 + 溢出扫描） |
| A2a | `index.ts:386`（A2 内部） | — | `migrateLegacySkills()` 迁移旧格式技能 | 无 | 不接（TASKS #2 的 migration 半边；该行整体为可接）·空转：源=目标 |
| A2b | `index.ts:387`（A2 内部） | — | `ensureDiscoveredRoots()` 建技能目录 | 无 | **不做**（TASKS #20；仅 `mkdir`，写入路径自建） |
| A2c | `index.ts:343`（A2 启动初始化内部 `createMemoryInitializer`，`src/index.ts:274,339-347`） | `session_start` 初始化边界 | policy-only 溢出片段到期后全局 store 自动整合（`store.runOverflowSweep()`） | `src/scoped/overflow-sweep.ts`（`createOverflowEpisodeSweep`，`entry.ts:611-617` 构建，`entry.ts:683-688` `session_start` fire-and-forget 触发，直接扫 `core.scopeStore`） | **已接**（TASKS #28） |
| A2d | `index.ts:260`（`bindProjectFromCwd` 内部，`src/index.ts:236-265`） | 项目新绑定后 | 新绑定项目 store 的溢出片段整合（`newlyBound.runOverflowSweep()`） | `entry.ts:891-898` `projectStore.setConsolidator`（`toolTarget: "project"`）+ `entry.ts:456` `projectCharLimit` + `overflow-sweep.ts` 项目扫描（`session_start` 触发） | **已接**（TASKS #28） |
| A3 | `index.ts:394` | `before_agent_start` | 注入 memory policy / standing 段落 | `entry.ts:399` `promptSection()` | **已接** |
| A4 | `index.ts:492` | `message_end` | 捕获用户/助手消息（纠正检测等） | 未订阅（scoped 走 `review-flush` 与 `correction.ts`） | 已接（等价路径） |
| A5 | `index.ts:519` | `session_shutdown` | flush / 落盘 / 释放 | `session-search.ts:234` 亦有 + `review-flush` | **已接** |

### B. 工具注册（模型可调，`register*Tool`）

| # | 上游调用点 | 工具 | scoped 对应 | 状态 |
|---|---|---|---|---|
| B1 | `index.ts:424` | `registerMemoryTool` | `entry.ts:645`（project ref 由 #7 注入） | **已接** |
| B2 | `index.ts:505` | `registerMemorySearchTool` | `entry.ts:654` | **已接** |
| B3 | `index.ts:427` | `registerSkillTool`（`skillsEnabled` 门控） | `entry.ts:660` 同门控 | **已接**（`0.12.0-scoped.3` = #1） |
| B4 | `index.ts:503` | `registerSessionSearchTool`（两变体） | `entry.ts:713`（`mountScopedSessionSearch`，`session-search.ts:85`） | **已接**（#3） |
| B5 | `index.ts:138-153` | `registerProjectSkillDiscoveryHandler`（`resources_discover` 的安装器） | `entry.ts:675`（scoped 内联安装，不复用上游安装器） | **已接** = A1 的实现体 |

### C. 命令注册（`register*Command`，UI 输出通路）

| # | 上游调用点 | 命令 | scoped 对应 | 状态 | 断点 |
|---|---|---|---|---|---|
| C1 | `index.ts:476` | `/memory-consolidate` | `src/scoped/maintenance-commands.ts:69`，挂 `entry.ts:811` | **已接**（TASKS #12） | 接线前(2026-12-22): 命令形式不注册 — 上游 handler 走 `runDirectMemoryCompletion(ctx.model/…Registry)` + `execChildPrompt`（`auto-consolidate.ts:340,321-450`），是绕过注入 `complete` 的第二条 LLM 路径；现状: 端口保留命令形式、换掉传输，走 `runCompaction` → `runScopedCompaction`（与 `handle.compact()` 同源，目标 memory/failure/绑定的 project） |
| C2 | `index.ts:482` | `/memory-insights` | `entry.ts` §9 | **已接**（TASKS #10） | `registerInsightsCommand`（`insights.ts:64`），store + dbManager |
| C3 | `index.ts:483` | `/memory-skills` | `entry.ts` §9 | **已接**（TASKS #11） | 命令 + 工具 `skill_manage` + handle `listSkills()` |
| C4 | `index.ts:484` | `/memory-interview` | `entry.ts` §9 | **已接**（TASKS #13） | `registerInterviewCommand`（`interview.ts:13`） |
| C5 | `index.ts:485` | `/memory-switch-project` | `src/scoped/switch-project-command.ts:37`，挂在 `entry.ts:697` | **已接**（TASKS #14） | 端口上游只读清单：注入 `layout.projectsRoot` 替代 `resolveProjectsRoot`（`paths.ts:59-62`），notice 尾巴由 `process.cwd()` 换成视图绑定（`switch-project.ts:70`）；数据面来自 #7 |
| C6 | `index.ts:486` | `/learn-memory-tool` | `entry.ts` §9 | **已接**（TASKS #15） | `registerLearnMemoryCommand`（`learn-memory.ts:25`），静态文本 + 可选 `lineOverrides`（`entry.ts:141` 传租户替换） |
| C7 | `index.ts:487` | `/memory-sync-markdown` | 无 | **不做**（TASKS #16；not-applicable） | 扫 `AGENT_ROOT` 遗留布局（`sync-markdown-memories.ts:52-72`） |
| C8 | `index.ts:488` | `/memory-preview-context` | `entry.ts` §9 | **已接**（TASKS #17） | `registerPreviewContextCommand`（`preview-context.ts:25`） |
| C9 | `index.ts:489` | `/memory-pin`（`standingStore` 门控） | `entry.ts` §9 | **已接**（TASKS #9；模型写面 forbidden） | `registerStandingPinCommand`（`standing-pin.ts:52`）写租户 `standingFile` |
| C10 | `index.ts:506` | `/memory-index-sessions` | `src/scoped/maintenance-commands.ts:156`，挂 `entry.ts:812-815` | **已接**（TASKS #18） | 上游 handler 扫 `SESSIONS_DIR`/`AGENT_ROOT` 并自开 `DatabaseManager`（`index-sessions.ts:35,45,46`）；端口改为走注入 history port 的 `reindexScopedHistory`（`session-search.ts:554`，`mode:"full"`，与 `handle.reindexSessions()` 同源） |

> **C 组的真实断点不是传输层**（2026-12-14 更正；此前写的 `pi.sendMessage()`
> 宿主未实现是错的）。命令 handler **会执行**——`prompt()` 对 `/` 前缀派发
> （`agent-session.js:715`），输出走 `ctx.ui.*`（`notify` / `select` / `confirm` /
> `input`）。这层是 **Pi 的抽象**，由部署的宿主实现：agent-chat 完整桥接了它
> （`session.ts:1120` 绑 `createExtensionUIContext`；dialog → AG-UI
> interrupt+resume，notify → SSE `ui_notify` → CUSTOM `notify` 帧）。**fork 仓
> 自身没有也不该有 AG-UI**——命令只对 Pi API 编程，"帧有没有渲染端"是宿主的事。
> 所以每一行的理由都是**逐行的**（`wiring-verdict.md` §A 的六分类），不存在
> 一个共同的传输断点。2026-12-15 按这条把 6 条注册**补上**（C2/C3/C4/C6/C8/C9）；
> 2026-12-22 把 C1/C10 也补上（传输换成注入的 `complete` / history port，命令形式
> 照 upstream 注册；TASKS #12/#18 的「命令形式无消费者」判据被纠正）。现在只剩
> C7 不接（`AGENT_ROOT` 遗留布局，不做），C5 已接但保留 project 轴注入的断点说明。
