# 空白数据模板（`templates/data/`）

这是陪伴层各模块在 **`workspacePath`** 下的最小空白数据骨架，全部是零值初态或空账，不含任何真实聊天、情绪、昵称或日记。字段来自源码本身（各模块的 `freshState()` / `fresh()` / 加载器），不是手写的简化版。

## 怎么用

**推荐：一个都别复制。** 把插件配置的 `workspacePath` 指到一个新的空目录，正常使用即可。各模块在**第一次写入**时自动建目录、建文件；启动本身通常不写（例如情绪状态要等第一条消息的自动观察、第一次 `qq_feel` 或一次泄压才落盘）。哪些文件由哪段代码生成，见下表。

**想先预置结构**：把本目录下除 `_optional/` 以外的目录整份复制到 `workspacePath`。

- `state.json` 里的 `"createdAt": null`、`"updatedAt": null`、`"daily": {"date": null}` 是加载器接受的「空时间」，加载时会按当前时间补齐；不要把空时间手改成过去或未来的固定日期。
- 所有 `.jsonl` 都是 **0 字节**的合法空账（读取方都按 `\n` 切行并跳过空行）。JSONL 不能写注释，所以这里没有注释行，也不要自己塞占位行。第一行由模块追加。
- 模板是「可加载的空白骨架」，不是示例内容；想先看有内容的样子，去 [`examples/`](../../examples/README.md)。
- 不要直接把 `workspacePath` 指向仓库里的 `templates/data`；插件会往里面写，模板就脏了。复制到临时目录再用。

## 文件对照表

除 `_optional/` 外，路径都相对 `<workspacePath>`。表中的「首次写入」指真正有事件或调用工具时，不是插件启动那一刻。

| 文件 | 模块（源码） | 模板是什么 / 谁来写入 |
|---|---|---|
| `emotion/v3/state.json` | 情绪 `emotion.js` | `freshState()` 的空白 v3 状态：`version: 3`、`updatedAt: null`；38 项 `values` / `slowValues` 全为 0，`sensitivity` 全为 1，`tranches` 均为空数组；`relation` 四项各 `0.5`、`needsTally` 八类全零、`relationLog` / `sensitivityLog` / `recent` 空、`rumination` 空对象等。由 `persist()` 写入，首次自动观察、`qq_feel` 或泄压时生成。**不要手填数值**。 |
| `emotion/v3/history.jsonl` | 情绪 `emotion.js` | 0 字节。`persist()` 追加，记录 `observe` / `feel` / `interrupt` / `vent` 等事件（带 `at`、`values`）。只读审计用，不要改。 |
| `emotion/urge/state.json` | 情绪条 `urge.js` | `fresh()`：`{version:1, above:[], updatedAt:null, lastWakeAt:null}`。`above` 是当前在线上（≥75）的情绪 key，由 `scan()` 维护；别手写。只有 `scan()` 发现跨线/回落或 `recordWake()` 时才写盘，**一直没跨过 75 时可能没有这个文件**，缺失按空态处理。 |
| `emotion/urge/history.jsonl` | 情绪条 `urge.js`（桥接器调用） | 0 字节。`recordEvent()` / `recordWake()` 追加 `roll` / `heartbeat_roll` / `wake` / `fizzled` / `vent` 等小账。 |
| `body/state.json` | 状态节律 `body.js` | `fresh()` 的空白态：`version: 1`、`createdAt` / `updatedAt` 为 `null`、`energy: 0.75`、`sleepiness: 0.2`、`social: 0.6`、`curiosity: 0.65`、`lastInteractionAt: null`、`counts` 三项为 0。第一次 `note()` / `noteEmotion()` 才落盘。 |
| `body/history.jsonl` | 状态节律 `body.js` | 0 字节。每次 `note()` / `noteEmotion()` 追加一行：`inbound` / `outbound` / `heartbeat` / `emotion` / `fresh`。 |
| `language/state.json` | 用语本 `language.js` | `freshState()` 的空白 v2 状态：`version: 2`、时间与 `daily.date` 为 `null`、`seq` / `turnSeq: 0`、`items` / `heard` / `feedbackLog` / `usageLog` / `injections` 为空、`context` 空、`turnMemo: null`。来消息时 `observeInbound()`、或第一次 `qq_language` / `beginTurn()` 时写入。 |
| `language/history.jsonl` | 用语本 `language.js` | 0 字节。追加 `add` / `use` / `feedback` / `promote` / `rest` / `dormant` 等历史。 |
| `experience/ledger.jsonl` | 经历账 `ledger.js`；表达关 `gate.js`、预判 `lookout.js` 共用 | 0 字节。`recordInbound()` / `recordExpression()` / `recordFeeling()` 与 `qq_gate`、`qq_lookout` 追加：`episode.opened`、`inbound.received`、`response.received`、`expression.sent`、`feeling.recorded`、`gate.decided`、`gate.reviewed`、`lookout.predicted`、`lookout.reviewed`。**只能追加**；记忆箱的同步游标按行号记，截断或调行序会让同步错位（归档请停写后整份备份）。 |
| `heartbeat/history.jsonl` | 心跳小账 `heartbeat.js`（桥接器 `finalizeScheduledTurn` 写） | 0 字节。只在定时回合结束时追加一行，含 `at` / `atMs` / `endedAt` / `localDate` / `localTime` / `taskType` / `taskLabel` / `result`（`sent` / `silent` / `blocked_dnd` / `error`）/ `messageIds` / `mood` / `assistantSilence` / `promptExcerpt` / `sessionId` 等。DSH 定时任务没配就不会有记录。 |
| `memory-box/box.jsonl` | 记忆箱 `memory-box.js` | 0 字节。先从经历账追加同步 `raw.received` / `event.opened`，再由 `qq_memory` 追加 `event.updated`、`conclusion.recorded`、`private.noted`、`trash.*` 等。`raw-l数字` 的编号与经历账行号绑定，**不要手工伪造或改动**。 |
| `thoughts/book.jsonl` | 念头本 `thought-book.js` | 0 字节。`qq_thought` 记下时追加 `type:"thought"`，之后往后面追加 `spoken` / `faded` 状态记录；状态由回放得出。 |
| `_optional/proactive.json` | 免打扰状态（`heartbeat.js` 读写，和主动消息脚本共用） | 可选：`{version:1, sends:[], dndUntil:null, dndReason:null}`。它默认**不在** `<workspacePath>` 里：`proactiveStateFile` 留空时是 `<workspacePath>/../qq-setup/state/proactive.json`。确定路径后把这份文件复制过去（或用 `/dnd` 让它生成）。**文件缺失或损坏时，定时回合按「静音优先」处理**，所以在用定时心跳/日记之前先配好。 |

## 哪些不要手填

- 情绪、状态节律、用语本、情绪条、心跳、经历账、记忆箱、念头本这些 `state.json` / `.jsonl` 都是**模块自己的账**。正常使用只读不写：`qq_feel`、`qq_gate`、`qq_lookout`、`qq_language`、`qq_thought`、`qq_memory` 会改它们；不要手工改数值、追加事件或补 `raw-l数字` 编号。换来的只会是校验失败、引用断掉或下次写入被覆盖。
- 想备份或迁移：先停掉写入，整份复制目录；不要只截取某几行，也不要在原文件上原地截断。
- `heartbeat/history.jsonl` 与 `_optional/proactive.json` 只由定时回合 / `/dnd` 写入，不要为了「测试」手写真实记录。

## 没有单独模板的状态（别找错地方）

- **表达关 / 预判**：没有自己的文件，事件就写在 `experience/ledger.jsonl`（`gate.*`、`lookout.*`）；空账就是没有记录。
- **日记**：不是 JSON 状态，格式样张是 [`../diary-sample.txt`](../diary-sample.txt)。日记目录不是插件层的 `workspacePath` 子项，放哪由你在提示词 / 定时任务里约定；`tools/selfcheck.cjs` 默认看 `<dataDir>/diary/`。
- **每日自检**：`selfcheck/YYYY-MM-DD.md`、`selfcheck/_data/`、`selfcheck/_state.json` 由 DSH 定时任务和 `tools/selfcheck.cjs` 产出，不是模块初态，本目录不预置。
- **上下文预算**：计数只在进程内存里，重启就重来，没有磁盘状态文件。
- **上游 / 调试文件**：`mediaDir` 下的会话映射、`chat-tails.json`、`qq-trace.jsonl`、`qq-inbox.jsonl` 等不属于陪伴层的数据模板；其开关默认关闭，而且可能含真实内容，不要照抄或提交。
