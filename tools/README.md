# 配套 CLI 工具（tools/）

这里放陪伴套件各状态模块的**只读查看 / 审计 / 自检**命令行工具。对外统一用功能名：
情绪（emotion）、状态节律（body）、情绪条（urge）、表达关（expression gate）、用语本（phrasing）、
经历账（ledger）、心跳（heartbeat）、每日自检（selfcheck）。

- 这些工具不包含任何真实数据、记忆、日记、密钥或本机配置；**只搬代码**。
- 默认数据目录是仓库根的 `data/`（相对路径，已被 `.gitignore` 忽略）；所有路径、时区、账号无关项都可用配置覆盖。
- 除了 Node 内置模块，**没有需要 `npm install` 的第三方依赖**。
- 所有工具都支持 `--help`（退出码 0，不读写数据）。

## 文件一览与依赖

| 文件 | 用途 | 运行依赖 |
|---|---|---|
| `lib/config.cjs` | 公共配置读取（`--config` / 环境变量 / `config.json`）与路径解析 | Node 内置 |
| `lib/time.cjs` | 公共时区日期工具（只依赖 `Intl`） | Node 内置 |
| `lib/plugin.cjs` | 定位并 `import()` 插件层模块 | Node 内置 |
| `emotion.cjs` | 情绪快照、每日轨迹摘要、对账/同权审计 | **需插件层 `emotion.js`** |
| `emotion-shadow.cjs` | E4/E5 离线影子模拟，输出 Markdown 报告（不写状态） | **需插件层 `emotion.js`**（含 `ATOM_KEYS`、`applySignedDelta` 等导出） |
| `body.cjs` | 查看状态节律的四个模拟变量 | **需插件层 `body.js`** |
| `urge.cjs` | 查看情绪条当前最高项与档位、追踪历史 | **需插件层 `emotion.js` + `urge.js`** |
| `gate.cjs` | 表达关判断小账的查看、待对账、统计 | **需插件层 `gate.js`** |
| `language.cjs` | 用语本状态 / 列表 / 预演 / 审计 / 指标 / heard / 每日收字材料 | **需插件层 `language.js`**；所有子命令在临时副本上构造引擎，不改数据目录 |
| `heartbeat.cjs` | 心跳小账本审计（对照时刻表） | **需插件层 `heartbeat.js`** |
| `ledger.cjs` | 经历账查询与对账 | 独立（只读 JSONL，不加载插件模块） |
| `session-memory.cjs` | 旧会话记忆索引：build / search / show / recent / list / selftest | 独立（只用 Node 内置模块与内置 zstd） |
| `selfcheck.cjs` | 每日自检数据摘要；`suggestion-get` / `suggestion-mark` 建议标记 | 独立读数据文件；用量一节会调用 `cost-scan.cjs` |
| `cost-scan.cjs` | 会话用量与费用估算（供 selfcheck 调用，也可单独使用） | 独立（Node 内置 zstd；不加载插件模块） |
| `config.example.json` | 示例配置，复制为 `tools/config.json` 使用 | — |

> `language.cjs` 的工具名保留为 `language.cjs`，它对应的对外功能名是**用语本（phrasing）**；数据目录沿用插件层的 `language/` 目录名（可用 `paths.phrasingDir` 覆盖）。
> `gate.cjs` 对应**表达关（expression gate）**。
> `urge.cjs` 是情绪条，只读展示 `emotion.js` 与 `urge.js` 的当前结果，不写值。

### 插件层依赖（诚实说明）

上表标了「需插件层」的脚本**不能脱离插件层独立运行**。它们通过动态 `import()` 调用插件层模块导出的类/函数，自己不复制这些实现：

- `emotion.cjs` ← `emotion.js`：`EmotionEngine`、`EMOTION_ATOMS`、`EMOTION_BY_KEY`、`BASE_HALF_LIFE_HOURS`、`DISPLAY_THRESHOLD`、`RELATION_NAMES`、`NEED_NAMES`
- `emotion-shadow.cjs` ← `emotion.js`：`EMOTION_ATOMS`、`ATOM_KEYS`、`applySignedDelta`、`clamp01`、`AUTO_UNIT`、`FEEL_UNIT`、`DISPLAY_THRESHOLD`
- `body.cjs` ← `body.js`：`BodyEngine`（`{ dir }` → `status()` / `historyFile`）
- `urge.cjs` ← `emotion.js`（`EmotionEngine`）+ `urge.js`（`topEmotion`、`bandOfValue`、`probabilityForBand`，以及可选的阈值导出）
- `gate.cjs` ← `gate.js`：`GateJournal`（`recent` / `pending` / `detail` / `stats`）
- `language.cjs` ← `language.js`：`LanguageEngine`、`LANGUAGE_KIND_LABELS`、`STAGE_LABELS`、`POSE_DIMENSIONS`
- `heartbeat.cjs` ← `heartbeat.js`：`readHeartbeatRecords`、`auditHeartbeat`、`formatHeartbeatAudit`

`ledger.cjs`、`session-memory.cjs`、`selfcheck.cjs`、`cost-scan.cjs` 本身不 `import()` 插件模块；但它们读取的是插件层写出的数据文件（或 DSH 会话存档），所以实际使用时仍需要这些数据源存在。

**插件层在哪里**：优先用 `COMPANION_PLUGIN_DIR` 或 `tools/config.json` 的 `pluginDir` 指定，目录可以是包含 `emotion.js` 等的 `lib/`，也可以是带 `lib/` 的包根目录。未配置时自动从当前目录、`tools/`、仓库根逐级向上查找：

- `<dir>/node_modules/dsh-onebot-qq/lib`
- `<dir>/plugin/lib`
- `<dir>/plugin/dsh-onebot-qq/lib`
- `<dir>/plugin/<任意子目录>/lib`
- `<dir>/plugin`

本仓库插件层整理在 `plugin/dsh-onebot-qq/lib` 时可被自动找到。找不到时脚本会列出已查找的目录并提示设置 `COMPANION_PLUGIN_DIR`。

## 环境要求

- **Node.js 22+**（实测 Node 24）。`session-memory.cjs` 与 `cost-scan.cjs` 使用 `zlib.zstdDecompressSync`；若你的 Node 22 小版本没有该 API，请升级到带 zstd 的版本。
- 无 npm 依赖：不需要 `better-sqlite3` 等第三方包。
- 依赖插件层的脚本还需要一份可 `import()` 的 ESM 插件模块目录（见上）。
- 跨平台（路径用 `node:path`、时区用 `Intl`）；默认时区是 `Asia/Shanghai`，可用配置改。

## 快速开始

```bash
# 1) 可选但推荐：复制示例配置到 tools/config.json，按需修改
cp tools/config.example.json tools/config.json

# 2) 指定插件层目录（也可以写进 config.json 的 pluginDir）
export COMPANION_PLUGIN_DIR=/path/to/dsh-onebot-qq/lib
export COMPANION_DATA_DIR=/path/to/companion-data

# 3) 看帮助（不会读写数据）
node tools/emotion.cjs --help
node tools/selfcheck.cjs --help

# 4) 典型只读查看
node tools/emotion.cjs --digest
node tools/emotion.cjs --audit --days 7
node tools/language.cjs status
node tools/gate.cjs recent --n 5
node tools/heartbeat.cjs --audit --days 7
node tools/ledger.cjs stats
```

Windows PowerShell 设置环境变量用 `$env:COMPANION_PLUGIN_DIR = '<路径>'`、`$env:COMPANION_DATA_DIR = '<路径>'`。
上面的 `/path/to/...` 都是占位符，请换成自己的目录。

## 配置

### 来源与优先级

1. 命令行 `--config <file>`（或 `--config=<file>`）——配置文件路径相对当前目录。
2. 环境变量 `COMPANION_TOOLS_CONFIG`——指向配置文件。
3. `tools/config.json`（若存在；已被 `.gitignore` 忽略）。
4. 内置默认值。

每个具体配置项还可以用对应环境变量覆盖配置文件里的值（环境变量优先）。**配置里的相对路径一律相对于仓库根目录（`tools/` 的上一级）**，`~` 会展开为用户主目录。空字符串表示使用默认值。

`config.example.json` 里有全部键的示例；所有值都是占位符或空值，不要提交真实配置。

### 配置项

| 配置键 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `dataDir` | `COMPANION_DATA_DIR` | `<仓库根>/data` | 陪伴数据工作区根目录；应与插件层的 `workspacePath` 保持一致 |
| `pluginDir` | `COMPANION_PLUGIN_DIR` | 自动查找 | 插件层 `lib/` 目录或带 `lib/` 的包根目录 |
| `timezone` | `COMPANION_TZ` | `Asia/Shanghai` | CLI 的日期/时间显示与按天筛选；需与插件层写入的 `localDate` 口径一致 |
| `sessionArchiveDir` | `COMPANION_SESSION_ARCHIVE_DIR`（也兼容 `DSH_SESSION_ARCHIVE_DIR`） | `<dataDir>/dsh-sessions` | DSH 会话存档目录，`session-memory.cjs build` 与 `cost-scan.cjs` 的输入；默认是相对目录，**使用时请显式配置为你自己的存档位置** |
| `sessionPrefix` | `COMPANION_SESSION_PREFIX` | 空（不筛选） | 只统计/纳入 `sid` 以该前缀开头的会话（例如给 OneBot 会话使用的统一前缀） |
| `costScanScript` | `COMPANION_COST_SCAN` | `<tools>/cost-scan.cjs` | `selfcheck.cjs` 用量一节调用的脚本路径 |
| `paths.emotionState` | `COMPANION_EMOTION_STATE` | `<dataDir>/emotion/v3/state.json` | 情绪状态文件 |
| `paths.emotionHistory` | `COMPANION_EMOTION_HISTORY` | `<dataDir>/emotion/v3/history.jsonl` | 情绪历史 |
| `paths.bodyDir` | `COMPANION_BODY_DIR` | `<dataDir>/body` | 状态节律目录（`state.json` / `history.jsonl`） |
| `paths.phrasingDir` | `COMPANION_PHRASING_DIR` | `<dataDir>/language` | 用语本目录（沿用插件层目录名） |
| `paths.urgeDir` | `COMPANION_URGE_DIR` | `<dataDir>/emotion/urge` | 情绪条追踪目录 |
| `paths.ledgerFile` | `COMPANION_LEDGER_FILE` | `<dataDir>/experience/ledger.jsonl` | 经历账（gate 也读这一本） |
| `paths.heartbeatFile` | `COMPANION_HEARTBEAT_FILE` | `<dataDir>/heartbeat/history.jsonl` | 心跳历史 |
| `paths.diaryDir` | `COMPANION_DIARY_DIR` | `<dataDir>/diary` | 日记目录（仅 `selfcheck.cjs` 使用；无目录则该项为空） |
| `paths.memoryVaultDir` | `COMPANION_MEMORY_VAULT_DIR` | `<dataDir>/memory-vault` | 长期记忆目录（仅 `selfcheck.cjs` 使用） |
| `paths.logsDir` | `COMPANION_LOGS_DIR` | `<dataDir>/logs` | 桥接日志目录（仅 `selfcheck.cjs` 使用） |
| `paths.selfcheckDir` | `COMPANION_SELFCHECK_DIR` | `<dataDir>/selfcheck` | 每日自检目录（日志、`_state.json`、`_data/` 快照） |
| `paths.sessionMemoryDir` | `COMPANION_SESSION_MEMORY_DIR` | `<dataDir>/session-memory` | 旧会话记忆索引输出目录 |
| `bridgeLogs.files` | — | 见 `config.example.json` | `selfcheck.cjs` 要检查的日志文件名列表 |
| `bridgeLogs.errorFile` | — | `autostart.err.log` | 取错误尾部用的日志文件名 |
| `bridgeLogs.activityFile` | — | `autostart.log` | 显示最后写入时间的日志文件名 |

`COMPANION_TOOLS_CONFIG` 不是配置项，而是另一个指定配置文件路径的环境变量。

### 数据目录约定（默认）

```
<dataDir>/
  emotion/v3/{state.json,history.jsonl}
  emotion/urge/{state.json,history.jsonl}
  body/{state.json,history.jsonl}
  language/{state.json,history.jsonl}          # 用语本；沿用插件层目录名
  experience/ledger.jsonl                      # 经历账、gate.*、lookout.* 事件
  heartbeat/history.jsonl
  memory-box/box.jsonl                         # selfcheck 读取
  diary/                                       # selfcheck 读取（可选）
  memory-vault/                                # selfcheck 读取（可选）
  logs/                                        # selfcheck 读取（可选）
  selfcheck/{_data/<date>.json,_state.json,<date>.md}
  session-memory/                              # session-memory build 输出
  dsh-sessions/                                # 默认的会话存档输入占位，可配置
```

以上都是默认值，可逐项覆盖。仓库不附带数据；`data/`、`tools/config.json`、`*.local.*` 等都在 `.gitignore` 里。

## 各工具用法

以下示例里的 `2026-01-02`、`<id>`、`/path/to/...` 均为占位符。

### emotion.cjs — 情绪查看（需插件层）

```bash
node tools/emotion.cjs                          # 当前情绪摘要
node tools/emotion.cjs --json
node tools/emotion.cjs --values --all
node tools/emotion.cjs --digest 2026-01-02
node tools/emotion.cjs --digest --json
node tools/emotion.cjs --audit --days 7         # 自动观察 vs 自评对账、同权审计、需求/调节统计
node tools/emotion.cjs --audit --date 2026-01-02 --json
```

### emotion-shadow.cjs — 离线影子模拟（需插件层）

读情绪历史在内存里重放 E4/E5 候选规则并输出 Markdown 报告。**不改任何情绪状态**，只写 `--out` 指定的报告文件（默认 `<dataDir>/emotion-shadow-report.md`）。

```bash
node tools/emotion-shadow.cjs
node tools/emotion-shadow.cjs --out /tmp/emotion-shadow-report.md
```

### body.cjs — 状态节律（需插件层）

```bash
node tools/body.cjs            # status，人类可读
node tools/body.cjs json       # 原始 JSON
```

### urge.cjs — 情绪条（需插件层）

```bash
node tools/urge.cjs            # 当前最高情绪、档位
node tools/urge.cjs json
node tools/urge.cjs history    # 最近 10 条情绪条追踪小账
```

### gate.cjs — 表达关判断小账（需插件层）

```bash
node tools/gate.cjs recent --n 5
node tools/gate.cjs pending --json
node tools/gate.cjs show <小账编号>
node tools/gate.cjs stats
```

### language.cjs — 用语本（需插件层）

所有子命令都先把 `state.json` 复制到临时目录再构造引擎，结束后删除临时目录，**不会改数据目录**。

```bash
node tools/language.cjs status
node tools/language.cjs status --json
node tools/language.cjs list --all
node tools/language.cjs list --stage sprout --json
node tools/language.cjs preview --emotion 温暖,期待 --text "最近一句来话"
node tools/language.cjs audit --json
node tools/language.cjs metrics
node tools/language.cjs heard
node tools/language.cjs daily-brief --date 2026-01-02
```

### heartbeat.cjs — 心跳小账审计（需插件层）

```bash
node tools/heartbeat.cjs --audit --days 7
node tools/heartbeat.cjs --audit --days 7 --json
```

### ledger.cjs — 经历账（独立）

```bash
node tools/ledger.cjs stats
node tools/ledger.cjs recent --n 3
node tools/ledger.cjs show <经历编号>
node tools/ledger.cjs audit --date 2026-01-02
```

### session-memory.cjs — 旧会话记忆索引（独立）

读取 DSH 会话存档，抽取「用户原话 + 助手最终回复文字」建成本地可检索索引；不索引 reasoning、工具调用、系统提示、运行时快照。**`build` 会写入 `<dataDir>/session-memory`，但从不写源存档**；其余查询只读该索引。

```bash
# 先把存档目录指向自己的 DSH 会话存档（环境变量、配置都可以）
export COMPANION_SESSION_ARCHIVE_DIR=/path/to/dsh/sessions
node tools/session-memory.cjs build
node tools/session-memory.cjs search --query 关键词 --role assistant
node tools/session-memory.cjs search --query "词一 词二" --any --after 2026-01-01 --limit 8
node tools/session-memory.cjs show --session <会话id或片段>
node tools/session-memory.cjs recent --limit 10
node tools/session-memory.cjs list --query <标题或cwd关键词>
node tools/session-memory.cjs selftest    # 在临时目录里 build/search/show 自测，不碰真实数据
```

### selfcheck.cjs — 每日自检（独立读数据）

汇总经历账、记忆箱、情绪、用语本、状态节律、心跳、预判、表达关、日记、长期记忆、桥接日志与用量，打印摘要，并把快照写到 `<selfcheckDir>/_data/<date>.json`。用量一节通过 `cost-scan.cjs` 统计会话存档；`cost-scan.cjs` 不可用或存档为空时只影响这一节。

> **条数口径：** 摘要里的「记忆箱 共 N 条」是 `memory-box/box.jsonl` 的全部行数（包含原料、事件更新、结论、私箱、垃圾桶等各类记录），不是独立事件或记忆的条数。示例的 61 行对应 30 条原料、10 条事件更新、3 条结论等。

```bash
node tools/selfcheck.cjs                     # 打印摘要并写快照
node tools/selfcheck.cjs --json              # 打印原始采集结果（同样写快照）
node tools/selfcheck.cjs suggestion-get      # 读 <selfcheckDir>/<date>.md 的「## 今日建议」
node tools/selfcheck.cjs suggestion-mark     # 在 <selfcheckDir>/_state.json 里标记已汇报
```

`suggestion-get` 只读；`suggestion-mark` 只写 `<selfcheckDir>/_state.json`；`--json` 和默认摘要会写 `_data/<date>.json`。

### cost-scan.cjs — 会话用量与费用估算（独立）

从 DSH 会话存档里的 `assistant/message` usage 统计当天用量并估算费用。**只读存档**；`--json <file>` 才写一个输出文件（`selfcheck` 会用它）。价目表和峰谷时段是 2026-12 记录的 `deepseek-flash` 公开价示例，**不是实时价格，也不覆盖其他模型**；请按自己的模型/价格核对并修改源码里的 `PRICES`、`isPeak`。

```bash
node tools/cost-scan.cjs --archive-dir /path/to/dsh/sessions
node tools/cost-scan.cjs --archive-dir /path/to/dsh/sessions --json /tmp/usage.json
node tools/cost-scan.cjs --archive-dir /path/to/dsh/sessions --turns <会话id前缀>
node tools/cost-scan.cjs --archive-dir /path/to/dsh/sessions --session-prefix <会话id前缀>
```

## 写入边界一览

- **只读**：`emotion.cjs`、`body.cjs`、`urge.cjs`、`gate.cjs`、`heartbeat.cjs`、`ledger.cjs`、`language.cjs`（临时副本渲染后删除）、`session-memory.cjs` 的查询子命令、`selfcheck.cjs suggestion-get`。
- **写自己的输出**：`emotion-shadow.cjs`（只写 `--out` 报告）；`session-memory.cjs build`（写 `<dataDir>/session-memory`）；`cost-scan.cjs --json <file>`；`selfcheck.cjs`（写 `_data/<date>.json`；`suggestion-mark` 写 `_state.json`；用量临时文件 `_data/_usage_tmp_<pid>.json` 用后即删）。
- 所有写入目标都来自配置/参数；默认落在 `data/` 下，不在仓库源码树里写真实数据，也不会改写实机插件层状态。

## 来源与许可

- `tools/` 下的这些脚本是本项目**自己写的通用配套 CLI**（自研，随项目按根目录 `LICENSE` 的 MIT 许可发布）。整理时做了改名、去私名、去本机硬编码、补配置与帮助文本。
- 标「需插件层」的脚本只在运行时 `import()` 插件层 `dsh-onebot-qq` 的导出，**没有把插件层或上游代码复制进 `tools/`**。`dsh-onebot-qq` 是第三方开源项目（BSD-3-Clause；上游与派生说明见根目录 `NOTICE.md`）。
- `cost-scan.cjs` 里的价目数字是公开定价的参考记录（非第三方代码）；实际价格以服务商为准。
- 没有搬运任何真实数据、状态、记忆、日记或密钥；仓库示例和自测数据均为占位或临时生成。
