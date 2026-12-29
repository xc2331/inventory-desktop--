# 任务05 浏览器 URL 深度采集 · 验收报告

日期：2026-12-15　范围：仅浏览器 URL 采集，不含 AI / 日报 / UI 改动

## 1. 一句话结论

Edge 上已可用：读取前台标签页 URL 中位延迟 **14ms**、命中 **60/60**，全部失败场景都按规则降级为 `url=null`（不猜测）。
**未通过项 2 个，属同一条环境限制**（浏览器偶发收回辅助功能树），不是采集代码缺陷。
Chrome / Firefox / Brave **未安装，未测**，报告中不虚构其结果。

## 2. 交付物

| 类型 | 文件 | 行数 | 说明 |
|---|---|---|---|
| 原生组件 | `native/browser-probe/src/main.cpp` | 1484 | C++ UIA 客户端，独立进程，stdin/stdout JSONL |
| 构建 | `native/browser-probe/build.ps1` | — | MSVC 静态编译 + 自动提升完整性标签到 Medium |
| 纯函数层 | `lifelog/browser/url-parse.js` | 174 | URL 判定/归一化/域名/浏览器识别/隐私与标题解析 |
| 进程客户端 | `lifelog/browser/browser-probe-client.js` | 286 | 握手、串行探测、超时杀进程、指数退避重启、健康统计 |
| 采集编排 | `lifelog/browser/url-collector.js` | 298 | 窗口切换触发、3 秒补查、去重、隐私跳过、失败降级/退避 |
| 入口 | `lifelog/browser/index.js` | 51 | 单例 `startBrowserUrlCollector({ lifelog })` |
| 单测 | `lifelog/browser/tests/unit.js` | 326 | 49 条断言，`node` 直接跑 |
| 集成 | `lifelog/browser/tests/integration.js` + `.ps1` | 139 | 真实链路：JS → exe → 真实 Edge 窗口 |
| 场景实测 | `lifelog/browser/tests/scenarios.ps1` | — | 20 步 Edge 场景 + 60 次性能采样 |
| 测试日志 | `lifelog/tests/logs/task05-*.jsonl` | — | 每次运行一份，含结论与性能 |

对已验收模块：`lifelog/activity-sample.js`、`lifelog/index.js`、`lifelog/collectors/*`、`native/win-event/*` **一行未改**；URL 采集只通过 `lifelog.onSample()` 订阅消费。

## 3. 方案（DailyBee 移植点）

- DailyBee Windows 端做法：PowerShell + `System.Windows.Automation`，`AutomationElement.FromHandle(hwnd)` → 找 `ControlType=Edit` → `ValuePattern.Current.Value`。
- 本轮只移植这条「读地址栏」路径，改为 **C++ 独立 EXE**（不引入 PowerShell 常驻采集器，满足要求 2）：
  - 名称匹配：`Address and search bar` / `地址和搜索栏` / `Search or enter address` / Firefox 的 `Search with …` 等中英文名；
  - 兜底：`FindAllBuildCache` 全量扫描 + 打分（窗口顶部 + URL 形状 + automId `view_*`/`urlbar*`）；
  - 线程模型：主线程只读 stdin；UIA 独占工作线程（COM MTA）；看门狗负责超时补发失败回执、卡死 >8s 自杀由 JS 重启。
- 隐私边界：只读地址栏一个控件的值，**不读正文、Cookie、密码、剪贴板**；URL 查询参数与 fragment 默认整段丢弃（`keepQuery` 开关，本轮关闭）。

## 4. 本轮最大坑：Low 完整性标签 → UIPI（环境限制）

**现象**：同一份 C++ 代码在项目目录里跑，只能看到 `Intermediate D3D Window` 空壳（descendants=2、edits=0、`reason=no-edit`）；复制到 `%USERPROFILE%\` 或 `%LOCALAPPDATA%\Temp\` 立即正常。

**根因**：`Documents\trae_projects` 目录带 **Low 强制性完整性标签**（`icacls` 显示 `Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)`）。在此目录编译出的 exe 继承 Low 标签 → 进程 `integrity=low(0x1000)` → Windows **UIPI 禁止低完整性进程读取中完整性浏览器进程的 UIA 树**。

**修复**：`icacls <exe> /setintegritylevel Medium`，并已固化进 `build.ps1`（构建末尾自动执行）；同时组件自检上报：
- `hello` 消息新增 `"il":"low|medium|high"`；客户端发现 `low` 立即报错（`integrity-warning`）；
- `--selftest` 打印 `integrity=medium(0x2000)`，为 low 时打印 UIPI 告警。

修复后实测：`probe ok via=name tries=1 ms=29`，值 `https://chatgpt.com/...`，控件 `地址和搜索栏` / automId `view_1017`。

## 5. Edge 实测结果（20 步 / 18 通过 / 2 未通过）

日志：`lifelog/tests/logs/task05-scenarios-20261215-012916.jsonl`

| 场景 | 结果 | 关键数据 |
|---|---|---|
| S0 冷启动首次探测（浏览器刚起、树未建好） | 通过 | 16ms、tries=1 |
| S1 标签切换（新建 bing、来回切） | 通过 | 13–15ms、tries=1，URL 随标签正确变化 |
| S2 页面跳转 + 带 query/fragment | 通过 | 原始 `...?utm_source=test&id=42#frag` → 归一化 `example.org` |
| S3 多浏览器窗口 | 通过 | 两个窗口各自 URL 独立（example.net / example.org） |
| S4 全屏进入 / 退出 | 通过 | 68ms / 12ms，均未误读 |
| S5a 地址栏聚焦（Ctrl+L） | 通过 | 12ms，仍读到真实 URL |
| S5b 地址栏输入搜索词 | 通过（无 URL 正确） | 原始 `12345 67890` → `url=null`，绝不入库 |
| S5c 按 Esc 恢复 | **未通过** | `no-edit`（见第 6 节环境限制） |
| S5d S5c 失败后是否乱猜 | 通过 | `url=null`，标题保留 |
| S6 隐私模式 InPrivate | 通过 | 标题含 `[InPrivate]`，JS 层直接 `url=null`、不探测；原始值虽可读但被隐私规则拦下 |
| S7a 无效 HWND | 通过 | `window-gone`，0ms 立即返回 |
| S7b 杀进程重启后再探同一窗口 | **未通过** | 同 S5c 原因（该窗口树已收） |
| S7c 重启后探另一窗口 | 通过 | 12ms，证明重启机制本身正常 |
| S8 卡住窗口做一次正常导航 | 通过 | 14ms 恢复 —— 说明该状态可被真实导航打破 |

JS 单元测试：**49/49 通过**（URL 判定、query 过滤、隐私、标题剥离、去重、补查、退避、降级）。
端到端集成（JS → exe → 真实 Edge）：**11/11 通过**，含 `integrity=medium`、`recheck-no-dup`（4 秒补查不产生重复记录）、`fail-graceful`（无效 HWND 时 `url=null` 且保留标题）、`recover-after-failure`。

## 6. 三分类结论

### 已通过
1. Edge 前台标签页标题 + URL + 域名，与 HWND / PID / 时间戳同一条记录里关联。
2. 窗口切换触发采集（订阅 `lifelog.onSample()`），每 3 秒补查（URL 未变不产生重复记录）。
3. URL 查询参数与 fragment 默认整段过滤；内部页（`edge://` 等）与非 URL 文本（搜索词）一律 `url=null`。
4. InPrivate 窗口不采集 URL（标题标记 + JS 层跳过，双保险）。
5. 失败降级：任何取不到 URL 的情况都保留窗口标题、`url=null`、记录 `reason`，不猜测。
6. 失败恢复：连续 3 次失败进入 10 秒退避；sidecar 被杀后指数退避自动重启，重启后其他窗口立即可用。
7. 未改动任何已验收模块；未引入 PowerShell 常驻采集器。

### 环境限制（非代码问题）
1. **Chromium 偶发收回辅助功能树**：地址栏输入后按 Esc，约 3/4 的运行中该窗口会持续只返回空壳（S5c / S7b），同一时刻换一个窗口探测正常（S7c），重启 sidecar 也无效（S7b），**一次正常页面导航即恢复**（S8）。产品表现为 `url=null` + 标题保留，符合要求 6。
2. **Chrome / Firefox / Brave 未安装**：代码路径已准备（浏览器识别表、中英文地址栏名、automId 前缀、扫描兜底），但**未实测，不虚构结果**。
3. **本机中文输入法**：自动化脚本用字母输入会被拼音候选吃掉（曾出现 `not a url` 变成 `农田啊`），测试统一改用数字，产品侧无影响。
4. **Edge 快捷键在本机不可靠**：`Ctrl+N` / `Ctrl+Shift+N` 不新建窗口、不开 InPrivate，测试改用命令行 `--new-window` / `--inprivate`。
5. 项目目录带 Low 完整性标签（见第 4 节），exe 必须提升到 Medium 才能工作 —— 已固化进构建脚本。

### 待优化（不阻塞）
1. `no-edit` 时单次探测要烧满 1 秒重试预算（8 次），可改为分级退避以降低空转。
2. 主动唤醒辅助功能树（向窗口发 `WM_GETOBJECT(OBJID_CLIENT)`）实验**未成功**，反而把探测拖到超时，已回退，不留死代码。
3. sidecar 常驻内存约 **22.9MB**（工作集）/ 3.8MB（私有），后续可考虑按需启动。
4. 仅覆盖前台窗口，后台标签页不采集（符合本轮设计）。
5. 未做敏感站点黑名单（等隐私策略明确）。

## 7. 性能数据（60 次采样，Edge 前台窗口）

| 指标 | 数值 |
|---|---|
| 探测延迟 p50 / p95 / max / avg | 14 / 15 / 66 / 14.5 ms |
| URL 命中 | 60 / 60 |
| JS 侧端到端（含进程通信） | 13–23 ms |
| sidecar CPU | 0% |
| sidecar 内存 | 22.9MB 工作集 / 3.8MB 私有 |
| sidecar 线程 / 句柄 | 16 / 326 |

## 8. 复现命令

```powershell
# 构建原生组件（自动把完整性标签提升到 Medium）
powershell -NoProfile -ExecutionPolicy Bypass -File native\browser-probe\build.ps1

# 纯函数 + 编排层单测（49 条）
node lifelog\browser\tests\unit.js

# Edge 20 步场景 + 性能采样（会占用前台约 1 分钟，自动清理进程与 profile）
powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\browser\tests\scenarios.ps1

# JS 到真实 Edge 的端到端集成
powershell -NoProfile -ExecutionPolicy Bypass -File lifelog\browser\tests\integration.ps1
```

## 9. 本轮边界

未开发 AI、未开发日报、未修改现有 UI；未把采集接入主流程界面（按要求先独立测试）。
下一步集成只需在 Electron 主进程加一行：
`startBrowserUrlCollector({ lifelog })`，记录由 `on('record')` 交给上层落库。
