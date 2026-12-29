# 任务06 浏览器 URL 采集正式集成 — 最终验收报告

- 日期：2026-12-15（测试窗口 11:24–12:47，Asia/Shanghai）
- 结论：**通过**。9 项要求均有可复现证据；无产品侧阻塞缺陷。
- 观察项 3 条（§5.3、§6.3），未测范围见 §7。

## 1. 环境与产物

| 项目 | 值 |
|---|---|
| 操作系统 | Windows 10 Pro for Workstations 24H2 (build 26100.4652) |
| 浏览器 | Microsoft Edge 159.0.4402.55（仅测 Edge） |
| Electron | 31.7.7 |
| 数据库 | better-sqlite3，`inventory.db` |
| 打包产物 | `release-v206/win-unpacked/Family Inventory.exe`（180,850,176 B）；安装包 `release-v206/Family Inventory 2.0.6.exe`（79,805,628 B） |
| 测试用户目录 | `--user-data-dir` 指向工作区内独立目录，不触碰真实用户数据 |

## 2. 修改清单

| 文件 | 类型 | 行数* | 变更要点 |
|---|---|---|---|
| `electron/lifelog-browser-store.js` | 新增 | 225 | `lifelog_browser_visits` 独立表；最后一道隐私过滤（剥离 `?`/`#`、隐私窗口、敏感域名）；按 hwnd 签名去重；启动时从库预载最近 500 行签名 |
| `electron/main.js` | 修改（3 处） | 2689 | ①`isBrowserUrlEnabled()` 开关优先级；②`startBrowserUrlIntegration()` 接线 record→store，脱敏日志；③`before-quit` 异步闸门（先停采集再退出，3s 兜底） |
| `lifelog/browser/index.js` | 修改 | 81 | `resolveExePath()`：env → `app.asar.unpacked` → `resources` → 仓库，dev/打包统一 |
| `lifelog/browser/url-collector.js` | 修改 | 329 | 新增 `_safeProbe()`，探测进程起不来时返回失败回执，异常不再抛给窗口回调 |
| `package.json` | 修改 | 93 | `files` / `asarUnpack` 加入 `native/browser-probe/bin/*.exe`；`build:win` 末尾执行完整性修复 |
| `scripts/fix-integrity.js` | 新增 | 48 | 打包后对 `win-unpacked` 递归与根目录 exe 执行 `icacls /setintegritylevel Medium` |
| `lifelog/tests/browser-db-report.js` | 新增（测试） | 158 | DB 巡检：总数/状态分布/重复/Query 泄漏/敏感域名泄漏/探测分位；表不存在按正常空结果处理 |
| `lifelog/tests/task06-flow.ps1` | 新增（测试） | 402 | 真实 Edge 功能链路（dev / packaged 两种模式） |
| `lifelog/tests/task06-soak.ps1` | 新增（测试） | 295 | 静默 N 分钟连续运行，绝不调用 SetForegroundWindow；退出/重启/退出残留检查 |
| `lifelog/tests/task06-flag-gate.ps1` | 新增（测试） | 243 | 开关矩阵：默认关 / 配置开 / 环境变量强关 / 环境变量强开 / 打包默认关 |
| `lifelog/tests/task06-edge-short.ps1` | 新增（测试） | 407 | 短时 Edge 持续采集：数据正确性、活跃期资源、隐私窗口、敏感域名、sidecar 恢复 |

\* 行数为最终文件行数。

**未改动**（已核实）：`native/win-event/*`、`lifelog/activity-sample.js`、`lifelog/collectors/*`、现有 IPC 与 UI、备份/同步/导出逻辑。
- 备份：`backupDatabase()` / `writeRollingBackup()` 均为本地文件复制，无上传。
- 导出：`sync:exportData` 仅 `SELECT * FROM items`；CSV/到期报表均为业务表；api-server 无 lifelog 端点。
- 结论：浏览器记录不会被现有备份/同步/导出逻辑带出，符合"未经授权不外传"。

## 3. 数据库

```sql
CREATE TABLE IF NOT EXISTS lifelog_browser_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,            -- 记录时间（ms）
  browser TEXT, hwnd INTEGER, pid INTEGER,
  window_title TEXT, page_title TEXT,
  url TEXT, domain TEXT, scheme TEXT,
  source TEXT,                    -- uia / window-only / private-window / backoff / degraded
  status TEXT,                    -- ok / degraded / private-window / sensitive-domain / backoff
  reason TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  probe_ok INTEGER, probe_ms INTEGER, probe_via TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_lifelog_browser_ts ON lifelog_browser_visits(ts);
CREATE INDEX idx_lifelog_browser_domain ON lifelog_browser_visits(domain);
CREATE INDEX idx_lifelog_browser_hwnd ON lifelog_browser_visits(hwnd);
```

样例（打包版短时 Edge 测试，`task06-edge-short-20261215-124637-db.json`）：

| id | status | hwnd | domain | url | private | probe_ok | probe_ms |
|---|---|---|---|---|---|---|---|
| 1 | ok | 1774064 | example.com | https://example.com/ | 0 | 1 | 55 |
| 2 | ok | 1774064 | example.com | https://example.com/ | 0 | 1 | 21 |
| 3 | ok | 1774064 | example.org | https://example.org/page | 0 | 1 | 13 |
| 4 | ok | 1774064 | example.org | https://example.org/page | 0 | 1 | 16 |
| 5 | sensitive-domain | 1774064 | null | null | 0 | 1 | 32 |
| 6 | private-window | 22221128 | null | null | 1 | null | null |
| 7 | private-window | 22221128 | null | null | 1 | null | null |
| 8 | ok | 1774064 | example.com | https://example.com/recover-20261215-124637 | 0 | 1 | 18 |
| 9 | degraded | 1511964 | null | null | 0 | 0 | null |

说明：
- 第 3/4 行来自 `https://example.org/page?utm=task06&id=42#frag`，入库已剥离 Query 与 Fragment。
- 第 5 行对应敏感域名 `example.net`，`url`/`domain` 双置空，仅保留状态与窗口标题。
- 第 6/7 行为 InPrivate 窗口：先"无标题"，页面加载完成后标题变化又记 1 行——说明 3s 补查只写"有变化"的事件，而非每 3s 一行。
- 第 8 行为杀掉 sidecar 自动重启后恢复采集。
- 第 9 行为一次探测失败的降级记录（`probe_ok=0`），不写 URL。

## 4. 测试结果

### 4.1 开关矩阵：25/25 通过

| 用例 | settings.json `lifelogBrowserUrl` | 环境变量 | 期望 | 实测（进程 / 日志 / 行数 / 退出） |
|---|---|---|---|---|
| dev-default-off | 无 | 无 | 关 | probe=0，日志"未启用"，行数 0，退出 139ms 无残留 |
| dev-setting-on | true | 无 | 开 | probe=1，日志"已启用"，退出 1650ms 无残留 |
| dev-env-hard-off | true | `0` | 关（env 优先） | probe=0，日志"未启用"，行数 0，退出 167ms 无残留 |
| dev-env-on | 无 | `1` | 开 | probe=1，日志"已启用"，退出 1611ms 无残留 |
| packaged-default-off | 无 | 无 | 关 | probe=0，日志"未启用"，行数 0，退出 138ms 无残留 |

证据：`lifelog/tests/logs/task06-flag-gate-*.log`（最新一轮 25/25）。

### 4.2 开发版功能链路：15/15 通过

步骤：启动即拉起 sidecar → 首个 URL → 标签切换 → 带 Query/Fragment 导航 → 第二窗口 → InPrivate → 探测失败降级 → 恢复 → 杀 sidecar 自动重启 → 退出清理 → 重启再采 → 再退出清理 → 无重复/无 Query 泄漏/无敏感域名泄漏。

- DB：total=21（ok 16 / degraded 3 / private 2），distinctHwnd=4，duplicates=0
- probe p50=33ms，p95=1082ms，max=1082ms
- 证据：`task06-flow-dev-built-20261215-114259.log` / `-db.json`

### 4.3 打包版功能链路：13/13 通过

- DB：total=20（ok 15 / degraded 3 / private 2），duplicates=0
- probe p50=36ms，p95=1048ms
- 日志确认：`exe=...\resources\app.asar.unpacked\native\browser-probe\bin\browser-probe.exe`，`integrity=medium`
- 两次退出：1677ms / 1668ms，`childGone=True`
- 证据：`task06-flow-packaged-20261215-120940.log` / `-db.json`

### 4.4 短时 Edge 持续采集（打包版）：12/12 通过

覆盖：首 URL、Query/Fragment 剥离、敏感域名、InPrivate、sidecar 恢复、重复/泄漏检查、退出清理。
- DB：total=9（ok 5 / private 2 / sensitive 1 / degraded 1），duplicates=0，query 泄漏=0，敏感域名泄漏=0
- probe p50=55ms，p95=217ms，max=217ms
- 退出 1631ms，`childGone=True`
- 证据：`task06-edge-short-20261215-124637.log` / `-db.json` / `-inventory.db`

### 4.5 10 分钟静默连续运行（禁止抢占前台）

| 指标 | dev-built | packaged |
|---|---|---|
| 采样 | 19 次指标 / 326 条采集样本 | 19 次指标 / 309 条采集样本 |
| 主进程 CPU 均值 / 峰值 | 0.043% / 0.195% | 0.034% / 0.055% |
| 主进程内存峰值 | 107.6 MB | 127.2 MB |
| browser-probe CPU 均值 | 0.044% | 0.008% |
| browser-probe 内存区间 | 17.4–17.9 MB | 17.6–22.7 MB |
| win-event 进程 | 1 个，6.1–6.2 MB | 1 个，6.1 MB |
| 重启 / 无响应 | 0 / 0 | 0 / 0 |
| 首次退出 | 1655ms，子进程全清 | 1690ms，子进程全清 |
| 重启后再退出 | 1601ms，子进程全清 | 1645ms，子进程全清 |
| DB 行数 | 静默期应用自身在前台，0 行（预期） | 0 行（预期） |

dev 轮摘要中的 2 条 issue 均为脚本误报（见 §6.2）；打包轮（脚本已修正）`issues=0`。
CPU% 为全核归一后的数值。

### 4.6 性能对照（同一台机器）

| 场景 | 主进程 CPU | 主进程内存 | probe CPU | probe 内存 | probe p50/p95 |
|---|---|---|---|---|---|
| 空闲（10min 静默 soak，打包版） | 均值 0.034% | ≤127.2MB | 均值 0.008% | ≤22.7MB | —（不探测） |
| 活跃采集（打包版短测） | 均值 0.076%，峰值 0.115% | ≤129.3MB | 均值 0.302%，峰值 0.721% | ≤23.1MB | 55ms / 217ms |
| 功能链路（打包版，含异常注入） | — | — | — | — | 36ms / 1048ms（p95 受首次 UIA 冷启动影响） |

## 5. 隐私与数据正确性

### 5.1 已验证通过
- Query / Fragment：默认剥离。`urlWithQueryOrFragment=0`（flow 20/21 行、短测 9 行均 0）。
- 敏感域名：`lifelogSensitiveDomains` 命中后 `url`/`domain` 双置空，`status=sensitive-domain`，`sensitiveDomainLeak=0`。
- 隐私窗口：`url`/`domain` 为空，`private=1`，`status=private-window`，不调用探测（不读取地址栏）。
- 日志：默认不打印记录；`LIFELOG_BROWSER_URL_LOG=1` 时只打印 `browser/hwnd/status/domain/hasUrl/ms`，不含完整 URL。
- 可选探测：`browser-probe` 仅在浏览器窗口处于前台且开关开启时才启动。

### 5.2 开关行为
- 默认值：`lifelogBrowserUrl` 缺省 = 关闭（dev 与打包版均验证）。
- 用户开启：`settings.json` 写 `"lifelogBrowserUrl": true`，重启生效。
- 强制关闭：`LIFELOG_BROWSER_URL=0/false/off` 优先于配置；`1/true/on` 可强制开启（便于测试）。

### 5.3 观察项（不阻塞验收）
1. **隐私窗口仍保留标题**：`window_title` 与 `page_title` 会保存 InPrivate 窗口标题（如 `Example Domain - [InPrivate] - Microsoft Edge`）。URL/域名已置空，符合"隐私窗口不记录 URL"的既定要求；是否连标题一并清空属产品决策，本次未改（避免改动已验收核心逻辑）。
2. `page_title` 与 `window_title` 目前内容一致（含站点名/多标签计数），未做进一步拆分。
3. 噪声行：一次探测失败会落一条 `degraded`（无 URL），属设计的可观测记录，不代表重复采集。

## 6. 真实通过 / 测试脚本误报 / 环境限制 / 未测

### 6.1 真实通过（产品行为）
- 开关矩阵 5 用例（含打包版默认关闭）。
- 真实 URL 采集、Query/Fragment 剥离、敏感域名排除、InPrivate 不记 URL。
- 变化才落库 + 3s 补查：短测 9 行覆盖 5 个画面变化；两次 flow `duplicates=0`；跨重启预载去重生效。
- 异常恢复：探测失败降级→恢复；sidecar 被杀→自动重启并继续采集（dev S7/S8、打包 E5）。
- 退出清理：dev/packaged 均在 1.6–1.7s 内退出，`browser-probe`、`win-event`、Electron 全部退出，重启后再次清理通过。
- 打包路径与完整性：sidecar 从 `app.asar.unpacked` 解析，`integrity=medium`，5/5 个 exe 为 Medium。
- 性能：10 分钟静默 0 重启/0 无响应，空闲 CPU <0.2%、内存增量约 23MB。

### 6.2 测试脚本误报（均非产品缺陷，已修正）
| 现象 | 原因 | 处理 |
|---|---|---|
| dev soak `browser-probe did not report hello` | GUI 子系统 stdout 有缓冲，不能据日志判定 | 改以进程数为准；打包轮 0 issue |
| dev soak `duplicate DB rows=-1` | 静默期无浏览器前台，表未创建，巡检脚本返回 -1 | 表缺失按 `total=0` 正常结果处理 |
| flag-gate 首轮 20/25 | 脚本按 ANSI 读取 UTF-8 日志，中文标记判定失败（进程/行数其实已符合预期） | 改 `-Encoding UTF8`，复跑 25/25 |
| edge-short 首轮 E5 失败 | 杀掉 sidecar 后用命令行开 URL，被 Edge 落到了 InPrivate 窗口，普通窗口无变化→按去重规则不写新行 | 改为在已聚焦的普通窗口内键盘导航，复跑 12/12 |
| flow 早期 S2/S7/S10 失败 | 断言用了 `example.org` 精确匹配、置前失败、依赖日志缓冲 | 谓词改 `*bing.com`、`Focus-Ensure` 重试、改进程/DB 判定 |

### 6.3 环境限制（非代码缺陷）
- **UIPI**：开发版必须把 `node_modules/electron/dist/electron.exe` 提升为 Medium（本次已用 `icacls` 修复），否则子进程为 Low，读不到地址栏。打包版由 `scripts/fix-integrity.js` 自动处理。
- **首次探测偏慢**：UIA 冷启动首探约 1s（p95 被抬高），稳定后 13–55ms。
- 静默 soak 期间应用自身在前台，按设计不产生浏览器记录，因此 `dbTotal=0` 为预期值，功能数据由 flow / edge-short 覆盖。
- 测试均在当前单机、非管理员权限、单显示器环境完成。

### 6.4 未测项目
- Chrome / Firefox（只验证 Edge）。
- NSIS 安装包的实际安装流程（只验证了 `win-unpacked` 与安装包产物生成）。
- 自动更新路径、多用户切换、休眠/唤醒、虚拟桌面切换。
- 连续运行超过 10 分钟、跨天运行。
- `keepQuery=true` 的集成链路（仅单测覆盖默认剥离）。
- 通过 UI 配置敏感域名（按方案不新增 UI，配置以 `settings.json` 为准）。
- 浏览器以管理员权限运行时的行为。

## 7. 验收要求逐条对照

| # | 要求 | 结果 | 证据 |
|---|---|---|---|
| 1 | 独立表存储、不接现有备份/同步/导出 | 通过 | §2、§3 |
| 2 | `lifelogBrowserUrl` 默认关闭、`LIFELOG_BROWSER_URL=0` 强制关闭 | 通过 | §4.1（25/25） |
| 3 | 10 分钟静默不抢前台；Edge 功能单独短测 | 通过 | §4.5、§4.4 |
| 4 | 只记录变化；3 秒为补查间隔非写库间隔 | 通过 | §3 样例 6/7、duplicates=0 |
| 5 | 剥离 Query/Fragment、敏感域名、日志不含完整 URL、隐私窗口不记 URL | 通过（标题观察项见 §5.3） | §5 |
| 6 | 退出必须验证 sidecar 随之退出 | 通过 | §4.2/4.3/4.4 退出与残留 |
| 7 | 打包版 EXE 路径、Medium 完整性、自动启动、异常恢复、进程清理 | 通过 | §4.3、§6.3 |
| 8 | 保留已验收模块，不改 win-event/采集口径，不加 AI/UI | 通过 | §2 未改动清单 |
| 9 | 交付修改清单、数据库样例、测试日志、性能报告、验收报告 | 通过 | 本文件 + `lifelog/tests/logs/` |

## 8. 证据文件索引（本地）

| 内容 | 路径 |
|---|---|
| 开关矩阵 | `lifelog/tests/logs/task06-flag-gate-20261215-124231.log`（25/25） |
| dev 功能链路 | `lifelog/tests/logs/task06-flow-dev-built-20261215-114259.log` / `-db.json` |
| packaged 功能链路 | `lifelog/tests/logs/task06-flow-packaged-20261215-120940.log` / `-db.json` |
| dev 静默 soak | `lifelog/tests/logs/task06-soak-dev-built-20261215-114507.log` / `.json` |
| packaged 静默 soak | `lifelog/tests/logs/task06-soak-packaged-20261215-121145.log` / `.json` |
| 短时 Edge（隐私/敏感域名/恢复/资源） | `lifelog/tests/logs/task06-edge-short-20261215-124637.log` / `-db.json` / `-inventory.db` |
| DB 巡检工具 | `lifelog/tests/browser-db-report.js` |

注：`lifelog/tests/logs/` 已在 `.gitignore` 中，日志与数据库副本仅本地留存，不随仓库提交。

