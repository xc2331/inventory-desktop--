# LifeLog 交接文档

> 面向接手的编程 Agent。所有路径相对仓库根 `inventory-desktop/`。本轮不修改业务代码，仅新增本文档。

## 1. 技术栈 / 目录 / 命令

**栈**：Electron 31.7.7（内置 Node 20）+ Vite 5 + React 18 + Tailwind 3.4（CSS 变量主题）+ framer-motion + recharts + lucide-react；主进程数据层 better-sqlite3 11、文件监听 chokidar 3、窗口枚举 get-windows 9.3（**纯 ESM，只能动态 import**）。

**关键目录**

```
electron/          主进程：main.js（IPC 与装配）、preload.js、lifelog-*.js（聚合/AI/存储）
lifelog/           采集核心：index.js（LifeLog 门面）、activity-sample.js、collectors/、context/、files/、browser/
src/               渲染进程：App.jsx（视图路由）、components/、lib/api.js、lib/i18n.jsx
native/            win-event（前台窗口事件 exe）、browser-probe（浏览器 URL exe）
scripts/           make-update-info.js、fix-integrity.js、publish-*.js
lifelog/tests/     采集与聚合测试（logs/ 被 gitignore，含截图与临时脚本）
```

**命令**（`package.json`）

| 用途 | 命令 | 说明 |
|---|---|---|
| 开发 | `npm run dev` | vite:5173 + `DEV=true electron .` |
| 前端构建 | `npm run build` | 输出 `dist/` |
| Windows 打包 | `npm run build:win` | vite → electron-builder（portable）→ 生成 `release-v206/update-info.json` → 修复 asar 完整性 |
| 单测 | `npm test` | vitest |
| 原生重建 | `npm run rebuild` | better-sqlite3 |

**本机环境坑（已验证）**：① Electron 直接启动会因 GPU 进程崩溃退出（exit 1），需加 `--in-process-gpu`；② 打包时火绒会拦截 esbuild / electron-builder 删除 Temp 目录，需在沙箱外运行、或把 `TMP`/`TEMP` 指向项目内临时目录并手动清 `release-v206`。

**打包产物**：`release-v206/Family Inventory 2.0.6.exe`（portable，约 76MB，未签名）+ `update-info.json`。`build.files` 已含 `lifelog/**/*`（排除 `lifelog/tests/**`），原生 exe 走 `asarUnpack`。

## 2. 进度与已知问题

**已完成（按任务编号）**：04-A IdleProvider 状态检测 → 04-B 采集门控 → 06 浏览器 URL 采集（默认关）→ 07-B 应用上下文识别 → 08-B 文件活动与项目关联 → 09-A 数据落库 → 09-B 日/周/月聚合 + 证据分级 + 自检 → 10-A AI 草稿生成（数字校验）→ 10-B 确认保存与版本化 → **11-A 独立 LifeLog 页面（6 分区）**。

**11-A 状态**：界面完成、真实数据接入、已跑真实模型验证生成/编辑/重新生成/待确认警告，并已打包。**未做**：确认保存落库、历史删除、周/月视图逐项点击验收。

**已知问题（接手后优先看）**

1. 概览页偶现警告 `lifelog_browser_visits 读取失败: no such table` —— 浏览器采集默认关闭（`isBrowserUrlEnabled`，settings `lifelogBrowserUrl`），表未创建，属预期；聚合器未吞掉该警告。
2. 12-17 的实测数据存在重叠窗口区间（多开应用造成），导致 `checks.identityOk=false`（时间恒等式差额），是数据问题不是算法问题。
3. `src/components/ErrorBoundary.jsx` 自身有小 bug（`I18nContext` 未正常取值），非 11-A 引入。
4. `git status` 显示 `lifelog/tests/file-activity-live.js`、`task06-acceptance-report.md` 已修改，但 `git diff` 为空（仅换行符差异），**不要误删**。
5. 模型 `glm-4.6v-flash` 频繁 429（`该模型当前访问量过大`），草稿生成有重试但会明显变慢；可切 `opencode zen (mimo-v2.5-free)`。

## 3. 采集模块

| 文件 | 核心导出 | 实际采集内容 |
|---|---|---|
| `lifelog/index.js` | `class LifeLog`、`startLifeLog()/getLifeLog()/stopLifeLog()` | 门面单例；方法 `state() gate() pause(reason) resume() health() onSample() onFileActivity() contextAt(ts) stateAt(ts)`；内部 `_applyState()` 落状态、`_applyGate()` 驱动挂起（locked/sleep/paused 暂停窗口+文件采集） |
| `lifelog/activity-sample.js` | `STATES`、`QUALITY`、`SAMPLE_FIELDS`、`createSample()` | 统一样本字段：`timestamp/app/pid/windowId/title/url/filePath/projectPath/idleSeconds/state/source/quality`，缺值一律 null 不猜 |
| `collectors/window-collector.js` | `class WindowActivityCollector`（+`SOURCE_EVENT_FG/TITLE/POLL`） | 双通道：win-event 事件毫秒级触发 + 2s 轮询兜底，`foregroundThrottleMs=150`、`titleThrottleMs=300`；产出 sample 并广播 `change` |
| `collectors/window-provider.js` | `class WindowProvider`、`normalizeWindow()` | 唯一接触 `get-windows` 处；必须动态 `import()`；原生绑定缺失时静默返回 undefined，需自检 |
| `collectors/win-event-client.js` | `class WinEventClient` | 守护 `native/win-event/bin/win-event.exe`，stdin/stdout JSONL，握手/心跳/指数退避重启 |
| `collectors/idle-provider.js` | `class IdleProvider`、`computeStateSince()`、`lastInputAt()` | 用 Electron `powerMonitor` 读「距最后输入秒数」，默认阈值 180s、2s 轮询；状态 `active/idle/locked/sleep/paused/unknown`，输出 `stateSince` 与连续的 `awaySince` |
| `context/index.js` | `recognizeWindow(sample, meta)`、`recognizeContext()`、`explainContext()` | 追加 `context{app,category,documentName,projectName,projectPath,filePath,confidence}`，仅供归因不改原字段 |
| `context/app-adapters.js` | `CATEGORY`、`ADAPTERS`、`matchAdapter()` | IDE / Office / Explorer / PDF / Terminal 标题解析规则 |
| `context/title-parse.js` | `cleanTitle()`、`stripSuffix()`、`extractAbsolutePath()` 等 | 标题清洗、去后缀、取绝对路径 |
| `files/index.js` | `class FileActivityWatcher`、`judgeUserLikely()`、`judgeByContext()` | chokidar 监听配置目录（默认空不扫盘）；产出 `action/filePath/relativePath/fileName/ext/projectRoot/projectName/gitBranch/gitDirty/app/appCategory/userLikely/confidence/reason/eventCount` |
| `files/path-rules.js` | `isIgnoredPath()`、`relativePath()`、`rootOf()` | 忽略 node_modules/.git 等，路径归一 |
| `files/git-project.js` | `class GitProject` | 读 `.git` 得当前分支与脏标记 |
| `browser/index.js` + `url-collector.js` + `url-parse.js` | `startBrowserUrlCollector()`、`class BrowserUrlCollector`、`normalizeUrl()/extractDomain()/isPrivateWindow()` | 驱动 `native/browser-probe`，字段 `ts/browser/hwnd/pid/windowTitle/pageTitle/url/domain/scheme/status/private/probeOk/probeMs/probeVia`；**默认关闭** |

## 4. 数据库 / 数据流 / IPC

**库**：单库 `inventory.db`，路径 `resolveDbPath()`（`electron/main.js` L117/L119）：默认 `app.getPath('userData')/inventory.db`，settings 里 `dataDir` 可覆盖。

**表**（建表语句所在文件）

| 表 | 文件 | 关键列 |
|---|---|---|
| `lifelog_sessions` | `electron/lifelog-data-store.js` `SCHEMA_SQL` | session_id、started_at、ended_at、exit_type |
| `lifelog_window_events` | 同上 | app、pid、title、url、file_path、project_path、state、quality、started_at、last_seen_at、duration_ms |
| `lifelog_context_events` | 同上 | category、document_name、project_name、confidence、inferred |
| `lifelog_file_activities` | 同上 | action、relative_path、ext、project_name、git_branch、git_dirty、user_likely、reason、event_count |
| `lifelog_state_events` + `lifelog_state_meta` | `electron/lifelog-state-store.js` `_ensureTable()` | ts、state、state_since、away_since、idle_seconds、previous_state |
| `lifelog_browser_visits` | `electron/lifelog-browser-store.js` `_ensureTable()` | url、domain、status、private、probe_via |
| `lifelog_summaries` | `electron/lifelog-summary-store.js` `SCHEMA_SQL` | period_type/label、body_json、body_text、stats_json、model_json、version、needs_review、confirmed_at、deleted_at |

**数据流**：`win-event.exe` → `WindowActivityCollector`（+2s 轮询）→ `LifeLog`（附 context）→ `LifeLogDataStore.recordSample / recordStateChange / recordFileActivity` → SQLite → `LifeLogAggregator.daily/weekly/monthly(anchor)` → IPC `lifelog:stats:get` → `LifeLogView`。装配点：`electron/main.js` L2902-2969（app.whenReady 内）；关闭顺序见 L2986 `before-quit` 闸门。

**聚合报告结构**（`electron/lifelog-aggregator.js` `aggregate()` L669）：`{kind,label,range,sessions,apps,sites,projects,categories,files,timeline,byDay,evidence,warnings,totals,checks}`；`totals` 含 `rangeMs/sessionMs/activeMs/idleMs/afkMs/lockedMs/sleepMs/pausedMs/unknownMs/unobservedMs/coverage/sampleGaps`；`checks` 含 `identityOk/appSumMatchesActive/projectSumMatchesActive/timelineSorted/overlapPairs`。

**IPC**（`preload.js` L64-81 暴露 `window.lingguang.lifelogSummary.*` 与 `.lifelog.*`；注册 `main.js` L1270 `registerLifeLogSummaryIpc()`、L1382 `registerLifeLogIpc()`）

- 总结：`lifelog:summary:generate|regenerate|edit|confirm|history|get|delete|drafts|getDraft`
- 统计：`lifelog:stats:get {kind,anchor}` → `{ok:true,report}`
- 采集：`lifelog:collector:status|pause|resume`
- 配置：`lifelog:watch:set {roots}` → 校验目录、最多 20 个、写 settings `lifelogFileWatchRoots`、返回 `restartRequired:true`（**重启生效**）
- 统一返回 `{ok:true,...}` / `{ok:false,error}`

## 5. AI 总结

- **数据来源**：只吃 09-B 报告，先经 `compactReport(report)`（`electron/lifelog-ai-summary.js` L77）压缩成汇总，**不含原始窗口标题/文件路径/URL**。
- **提示词**：`buildSummaryPrompt()`（同文件 L193），`PROMPT_VERSION = '10B-2026-12-17'`。硬性约束：正文不写具体数字（数字由系统从聚合结果补）、只做定性归纳、每条标 `observed|inferred|unknown`、只返回 JSON（`headline/mainWork/projects/timeDistribution/uncertainties/suggestions`）。
- **模型调用**：`electron/ai-service.js` 的 `chatCompletion({settings,provider,messages,temperature,timeoutMs})`（L775），OpenAI 兼容 `POST {baseUrl}/chat/completions` + `Bearer key`；429 与 5xx 可重试。重试编排在 `generateActivitySummary()`（L533，默认最多 3 次尝试、按次退避）。
- **数字校验**：`normalizeNarrative()` → `validateNarrativeNumbers()`（L449，配合 `collectAllowedNumbers/parseDurationExpression`）——超范围数字先触发重新生成，末次仍不一致则草稿标 `needsReview=true` + `reviewReasons`。人工编辑 `edit()` 会重新校验并覆写该标记。
- **归档**：草稿只存 `LifeLogSummaryService._drafts`（内存 Map，`electron/lifelog-summary-service.js` L145），关进程即丢；`confirm()` → `LifeLogSummaryStore.saveConfirmed()` → `lifelog_summaries`，按 `(period_type, period_label, version)` 唯一索引递增版本，`remove()` 为软删除（`deleted_at`）。草稿 JSON 见 `buildDraft()`（L485）：`status:'draft'`、`confirmed:false`、`stats`（只读快照）、`summary`、`model`、`checks`。

## 6. 前端结构

- **路由**：无 react-router。`src/App.jsx` 用 `const [view, setView] = useState('items')`（L273）切换；视图值 `items / statistics / lifelog / settings / categories / locations / help / materials / locationMap / floorPlan / expiryAlerts`，每支一个 `motion.div` + `ErrorBoundary`。LifeLog 分支在 L707-720。`Sidebar`/`TopBar` 只在 `items` 视图内渲染。
- **入口**：`src/components/Sidebar.jsx` L106（RailButton）与 L245（ToolNav）新增 LifeLog 项，`activeView==='lifelog'`，文案 key `nav_lifelog`（`src/lib/i18n.jsx`）。
- **LifeLog 页面**：`src/components/LifeLogView.jsx` —— `kind('day'|'week'|'month')` + `anchor` + `activeTab`，调 `fetchLifeLogStats({kind,anchor})`，`PageHeader` + sticky 分段 tabs（framer-motion `layoutId`）+ `<main>` 滚动容器。
- **子组件**（`src/components/LifeLog/`）：`OverviewTab.jsx`（KPI/时间构成/警告/应用/项目/口径）、`TimelineTab.jsx`（时段分布+块列表）、`StatsTab.jsx`（条形/饼图/堆叠柱/运行表/文件/网站/自检）、`SummaryTab.jsx`（供应商下拉、生成/重新生成、草稿徽章、待确认警告、统计快照、可编辑表单、预览）、`HistoryTab.jsx`（列表+详情+删除 ConfirmDialog）、`SettingsTab.jsx`（采集状态/暂停恢复/监听目录）、`helpers.js`（格式化与 `shiftAnchor()` 等）。
- **复用**：`StatisticsView.jsx` 导出了 `KpiCard`（L605）、`ChartCard`（L630）、`CustomTooltip`（L729）；另有 `PageHeader`、`ConfirmDialog`、`ErrorBoundary`、`EmptyState`、`Toast`。样式走 Tailwind 语义色（`bg/surface/border/text-primary/primary/danger/warn/ok`，定义见 `tailwind.config.js` + `src/index.css`）。
- **物品页**：`App.jsx` 内联渲染 `Sidebar` + `TopBar` + `ItemCard/ItemForm/BulkEditBar/ItemForm/ExpiryAlerts` 等；物料库为 `MaterialLibrary.jsx` + `src/components/MaterialLibrary/{MaterialCard,DetailPanel,SearchBar,TypeSelector,helpers}`。

## 7. 截图 / OCR / 视觉 / 可复用依赖

- **截图**：`docs/screenshots/`（`main-interface.png`、`statistics-dashboard.png`、`floor-plan-editor.png`、`material-library.png`、`agent-inventory-summary.png`）；11-A 实跑截图为 `lifelog/tests/logs/screenshots-11A/`（**gitignore**，`01-overview`…`10-summary-review-warning` + `*-text.txt`）；根目录 `LifeLog功能总结与截图.zip` 为对外交付包（未跟踪）。截图方式：`electron --remote-debugging-port=9222` + CDP，脚本 `lifelog/tests/logs/ll-capture.ps1` + `ll-shot.mjs`（临时、gitignore）。窗口被遮挡会导致 `captureScreenshot` 挂起，需 `SetForegroundWindow` 置顶。
- **OCR**：`ai-service.js` `recognizeText()`；IPC `ai:ocrItem` / `ai:ocrMaterial`（`main.js` L1692/L1714），结果写入 `item_ocr` / `material_ocr` 表。
- **视觉识别**：`ai-service.js` `recognizeImage({image,db,settings,provider})`、`recognizeBatch(concurrency=3)`、`fetchModels()`、`testConnection()`；IPC `ai:recognize`（L1684）；前端 `src/components/AIRecognitionPanel.jsx`、`ItemForm.jsx`、`SettingsView.jsx`。
- **可复用依赖**：better-sqlite3（同步事务）、chokidar、get-windows、framer-motion（动画）、recharts（图表）、lucide-react（图标）、qrcode；原生 exe `native/win-event`、`native/browser-probe`（已 asarUnpack）。

## 8. Git 状态与需保留代码

- 分支 `master`，HEAD `ac043b4`（10-B）。**本轮 11-A 未提交**。
- 已修改未暂存（共 7 个，+226/-6）：`electron/main.js`(+149)、`electron/preload.js`(+8)、`src/App.jsx`(+19)、`src/components/Sidebar.jsx`、`src/components/StatisticsView.jsx`、`src/lib/api.js`(+34)、`src/lib/i18n.jsx`(+2)。
- 新增未跟踪：`src/components/LifeLogView.jsx`、`src/components/LifeLog/`（6 个 Tab + helpers）、`LifeLog功能总结与截图.zip`。
- 另有 2 个 `lifelog/tests/*` 显示 modified 但 diff 为空（换行符），无需处理。
- **必须保留**：上述 7 个改动 + LifeLog 新组件；尤其不要回滚 `main.js` 的 `registerLifeLogSummaryIpc()` / `registerLifeLogIpc()` 与 `before-quit` 清理闸门，也不要删 `preload.js` 的 `lifelog` / `lifelogSummary` 桥。
- 待办：确认保存落库、历史删除、周/月视图逐项验收；确认后再按项目习惯提交（每任务一提交，提交信息用「编号 + 中文摘要」）。
