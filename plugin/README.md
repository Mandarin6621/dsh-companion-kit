# DSH Companion Kit · 插件层

这里放的是 **dsh-onebot-qq v0.12.1 的陪伴层修改版**，是一份可直接替换进 DSH profile 的完整运行包，不是上游官方发布，也不是独立的 QQ 协议端。

- 运行包目录：[dsh-onebot-qq/](dsh-onebot-qq/)
- 改动与脱敏记录：[CHANGES.md](CHANGES.md)
- 上游项目：[mario841859784/dsh-onebot](https://github.com/mario841859784/dsh-onebot)

> 这份包来自作者已在实机使用的修改版，移除了备份、个人称呼和本机路径，并把与个人环境绑定的两个外接功能改成了显式开关。除本页说明的修改外，QQ 通道、NapCat 对接、发送工具和设置页仍沿用上游实现。

## 它是什么

[dsh-onebot-qq](dsh-onebot-qq/) 为 DeepSeek Harness（DSH）提供 OneBot 11 / QQ 通道。本目录中的版本在上游 v0.12.1 上增加了一层可选的「陪伴」能力：记录情绪与经历、自我表达前的小自检、从真实对话中积累用语、可检索的记忆箱、念头本、预判与对账，以及围绕这些记录运行的协商式主动机制。

它是**文件和流程的扩展**，不是另一个模型，也不替代 DSH 自身。模块里的状态是本地模拟值和提示词，不是对真实生理或心理的测量。

## 与上游的关系和许可

- 基线：上游 `dsh-onebot-qq` **v0.12.1**；目录名和包名保持不变，以便 DSH profile 按原入口加载。
- 上游：[https://github.com/mario841859784/dsh-onebot](https://github.com/mario841859784/dsh-onebot)，许可 **BSD-3-Clause**。
- [dsh-onebot-qq/LICENSE](dsh-onebot-qq/LICENSE) 是上游原许可与版权声明，未改写；[dsh-onebot-qq/README.md](dsh-onebot-qq/README.md) 与 [README.en.md](dsh-onebot-qq/README.en.md) 是随版本附带的上游文档，未改写，其中没有逐一列出本目录的陪伴层改动。
- 陪伴层是派生修改，不是上游作者的作品；对上游原有文件的修改及新增文件见 [CHANGES.md](CHANGES.md)。本仓自行编写部分的许可沿用仓库根 [LICENSE](../LICENSE)（MIT）；上游原有代码及其修改版仍按 BSD-3-Clause 分发。
- 上游声明保留在包内，不应把本修改版冒充为上游 v0.12.1 原版。若再分发，请同时保留本目录、上游许可和版权声明。

## 包含什么

以下名称是对外功能名；括号内为代码入口。主要记录/注入模块默认开启，可单独关闭；静默换会话提示和两个可选外部接口默认关闭。

| 功能 | 代码 | 能做什么 |
|---|---|---|
| 情绪 | `emotion.js`、`emotion-tool.js`、`urge.js` | 观察对话中的情绪线索，也允许用 `qq_feel` 自评当前感受；有衰减、累积、敏感度适应、半衰期不同的短情绪与慢层、关系慢变量。情绪过线时可按代码中的阈值将「想主动开口」的倾向写进提示词，过线可自唤醒并泄压。 |
| 表达关 | `gate.js`、`gate-tool.js` | 每回合注入一张开口前自检小卡；`qq_gate` 可记下「回 / 等 / 收」、把握和理由，事后对账。只记录判断，不修改情绪值。 |
| 用语本 | `language.js`、`language-tool.js` | 从实际相处中积累说法、图式、习惯、姿态和反例；`qq_language` 负责记、回响、升格、休息、停用、恢复、撤销等。只在有记录时注入一小段，不预装腔调。 |
| 记忆箱与垃圾桶 | `memory-box.js`、`memory-box-tool.js` | 从经历账同步原料，形成事件、结论和带来源的签；分近事箱、热箱、冷箱、私箱和垃圾桶。可通过 `qq_memory` 取用、标注、对账、把暂时不想惦记的内容放进垃圾桶；被线索碰醒的桶内条目会短暂回到提示。 |
| 念头本 | `thought-book.js`、`thought-book-tool.js` | 只追加记录自己冒出来、尚未说出口的念头；`qq_thought` 可记、翻、标为说过了或放凉。有未结念头时最多注入最新几条，不自动采集思维流水。 |
| 预判 | `lookout.js`、`lookout-tool.js` | `qq_lookout` 记录对眼前一步的预判、依据、把握，事后拿真实结果对账；不自动预测，也不替代判断。结果写进经历账。 |
| 经历账 | `ledger.js` | 只追加的共同经历底稿：进站原话、实际发出的表达、情绪自评、回应，以及表达关和预判事件。其他模块从这里同步或取凭证。 |
| 自由心跳与任务分类 | `heartbeat.js` | 记录定时醒来（已发出、选择沉默、被免打扰拦下、出错）；从调度壳的提醒标题识别自由心跳、每日日记、提醒等类型；提供 `/dnd` 与免打扰状态读写、心跳审计。**真正的定时触发与日记/自检流程不在此包内**，见下文。 |
| 状态节律 | `body.js` | 四个 0–1 的模拟变量——精力、困倦、想说话、兴致——按昼夜与收发消息推进，作为「今时底色」注入；可在低精力时降低自动情绪观察增益，并在自评情绪后小幅联动。 |
| 上下文预算与换会话 | `context-budget.js`；`bridge.js`、`tools.js` 接入 | 当估计上下文、对话轮数或会话年龄触及阈值时，先给模型一个整理回合，再退役旧会话并开新会话；管理员私聊可调用 `qq_new_session` 主动预约。默认静默换会话。 |
| 急停 | `stop-intent.js`；`bridge.js` 接入 | 在管理员私聊且任务运行中，识别「停下」「先别做了」「打住」「等等」等短句并中断当前回合、清理排队。 |
| 跨端共享 / 外部显示端 | `bridge.js` 中可选接入 | 默认全关。设置 `ONEBOT_CROSS_END_MODULE` 可挂接外部跨端摘要；设置 `ONEBOT_PET_SAY_URL` 可把已发往私聊的纯文本同步给外部显示端。接口与环境变量见下文。 |

### 自研工具

`qq_feel`、`qq_gate`、`qq_language`、`qq_memory`、`qq_thought`、`qq_lookout` 由新增模块注册；`qq_new_session` 是加到原有工具文件的新工具。它们只在插件与对应模块开启时出现，不是上游原有工具。`qq_new_session` 面向管理员私聊；其余工具是否可被群成员看到仍受上游的成员权限分档控制。

### 对上游文件的接入改动

`bridge.js` 接入上述记录、提示词和工具；`index.js` 增加配置项；`commands.js` 增加 `/dnd [小时 原因|off|status]`；`tools.js` 增加 `qq_new_session`；`media.js` 允许 OneBot 上报的绝对本地文件路径入站，但仍须经 `fileRefRoots` 的 realpath 包含检查和大小上限。另为本轮脱敏调整了 `chat-tails.js` 的上下文中第二人称标签。逐项说明见 [CHANGES.md](CHANGES.md)。

## 安装

**先备份，先在测试 profile 里试。** 这是手动覆盖的派生包，不通过上游的 npm 包名单独发行；`dsh plugin ... add` 拉到的同名包是上游版本，不会自动包含本目录的改动。

1. **准备上游 v0.12.1 环境。** 按上游 v0.12.1 的安装说明，让目标 DSH profile 先具备并跑通 v0.12.1 的 QQ 通道及其依赖和挂载（例如先按上游说明安装 `dsh-onebot-qq@0.12.1`，确认 profile 的 `node_modules` 里已有所需依赖）。本包含完整运行文件，但**不含 `node_modules`**；peer 依赖（如 `@deepseek-ai/schemastery`）由 DSH 宿主解析，普通依赖由 profile 安装。不要用 npm 安装本目录来重新解析依赖，也不要删除 profile 里别的依赖。若在干净目录直接用裸 Node `import('./lib/index.js')` 报 `ERR_MODULE_NOT_FOUND '@deepseek-ai/schemastery'`，是缺 DSH 宿主的 peer 依赖，不是本包缺文件；只有装在 DSH profile 里并由宿主加载才具备这些依赖。
2. **停掉 DSH，备份原插件目录。** 目标位置通常是 `<DSH_HOME>/profiles/<profile>/node_modules/dsh-onebot-qq`。把整个原目录复制到一个备份位置，不要在 profile 里留下同名冲突目录。
3. **用整包替换。** 把本目录的 [dsh-onebot-qq/](dsh-onebot-qq/) 完整复制到上述位置，目录名必须仍叫 `dsh-onebot-qq`。它会覆盖上游同版本的实现；`package.json`、`LICENSE`、`cordis.patch.yml` 必须一起保留。不要把 `.bak` 备份再放进包里。
4. **配置与启动。** 上游已有的 profile 挂载（`dsh-onebot-qq` 主条目、`dsh-onebot-qq/settings-remote` 以及 `dsh-onebot` 的 config）继续使用。包内 [cordis.patch.yml](dsh-onebot-qq/cordis.patch.yml) 只声明入口，不要为它再写一份重复 insert。陪伴层新增开关写在 profile 的 `dsh-onebot` config 中，如下表。
5. **验证。** 重启后在日志中确认插件已挂载，并先在与实际使用隔离的测试 profile / 测试账号上观察。若异常，停掉 DSH，用步骤 2 的备份恢复整个目录。

**升级注意事项：** 上游升级或包管理器重装通常会覆盖这个目录，本目录没有合并工具。升级前先保留自己改过的文件；上游也更新了 `bridge.js`、`index.js`、`commands.js`、`tools.js` 等被陪伴层接入的文件，不能把新版本和本包直接混合覆盖后假定仍兼容。当前仅以 v0.12.1 为基线整理。

> 包内 `package.json` 仍保留 `name: dsh-onebot-qq`、`version: 0.12.1` 及上游仓库地址/peer 范围，目的是保持 profile 的原解析关系。这并不表示它是上游的官方 0.12.1 构建；请在本仓记录它的来源，不要把它以同名同版本发布到公共 registry。

## 配置（以源码为准）

完整配置 schema 在 [dsh-onebot-qq/lib/index.js](dsh-onebot-qq/lib/index.js) 的 `Config`；上游原有配置项的含义见包内上游 README。陪伴层新增项如下（均为 `index.js` 中实际声明的字段；默认值按源码）：

| 配置键 | 默认 | 说明 |
|---|---:|---|
| `contextAutoResetEnabled` | `true` | 上下文/轮次/年龄达到阈值时自动做整理回合并换新会话。 |
| `contextAutoResetMaxTokens` | `350000` | token 估计阈值；取最近一次模型响应用量，不是上下文窗口的精确测量。`<=0` 关闭该条件。 |
| `contextAutoResetMaxTurns` | `100` | 自然对话轮数兜底；`<=0` 关闭该条件。 |
| `contextAutoResetMaxAgeMs` | `14400000` | 会话年龄兜底，默认 4 小时；`<=0` 关闭该条件。 |
| `resetNoticeEnabled` | `false` | `false` 时静默换会话；`true` 才在 QQ 里发换会话提示。影响自动换会话、`qq_new_session` 与 `/new` 共用路径。 |
| `emotionEnabled` | `true` | 情绪引擎、每回合情绪提示与 `qq_feel` 的总开关。 |
| `slowLayerEnabled` | `true` | 情绪慢层。 |
| `relationLayerEnabled` | `true` | 关系慢变量。 |
| `emotionUrgeEnabled` | `true` | 情绪过线后的主动倾向/自唤醒机制。若不想让情绪影响主动开口，优先关闭它。 |
| `gateEnabled` | `true` | 表达关自检小卡与 `qq_gate`。 |
| `languageEnabled` | `true` | 用语本与 `qq_language`。 |
| `ledgerEnabled` | `true` | 经历账记录。 |
| `memoryBoxEnabled` | `true` | 记忆箱/垃圾桶与 `qq_memory`。 |
| `thoughtBookEnabled` | `true` | 念头本与 `qq_thought`。 |
| `lookoutEnabled` | `true` | 预判与 `qq_lookout`。 |
| `heartbeatLedgerEnabled` | `true` | 心跳/定时醒来的只追加小账本及任务分类记录。 |
| `dndHardGateEnabled` | `true` | 免打扰期间的定时回合硬闸；真实用户来消息不受它限制。 |
| `proactiveStateFile` | `''` | 免打扰状态文件。留空时解析为 `resolve(workspacePath, '..', 'qq-setup', 'state', 'proactive.json')`；建议显式给出绝对路径。 |
| `bodyEnabled` | `true` | 状态节律（模拟精力/困倦/想说话/兴致）总开关。 |
| `bodyCouplingEnabled` | `true` | 状态节律与情绪自动观察/自评之间的联动；`false` 只停联动，保留底色注入。 |
| `bodyShadowEnabled` | `true` | 旧名兼容开关；设为 `false` 也会停用整个状态节律。新配置优先用 `bodyEnabled`。 |

**`workspacePath` 很重要。** 陪伴层数据以它（上游原有配置项）为根；留空时的默认路径相对宿主进程的工作目录，不一定是你的预期位置。部署时建议设为实际工作区目录，并先确认权限。

**设置页的限制：** 新增的这组开关只声明在宿主侧 `Config`，没有加到上游 Web 设置面板的客户端 schema/文案中；请通过 profile 的 `dsh-onebot` config 配置。`settings-remote` 仍保留上游原有功能。如果日后要支持面板，需要另外同步 `client.js`、`settings-remote.js` 及对应 schema。

### 可选外部接口（默认关闭）

这两个环境变量是本脱敏包为原来的私有环境绑定提供的替代入口，不在 `Config` 的设置页面中：

- `ONEBOT_CROSS_END_MODULE`：指向一个**可信的 CommonJS 模块**的路径，由 Node `createRequire` 从进程加载，模块须导出 `renderForQQ()` 且返回将注入每回合的文本。未配置时不加载、不注册跨端提示词 section；加载失败或接口不符时只记 warn，QQ 通道仍工作。该模块在你的 DSH 进程内执行，能力等同于本机代码，勿指向来源不明的文件。
- `ONEBOT_PET_SAY_URL`：若设置，私聊中已经发出的文字段会以 `POST` JSON `{"say":["…"]}` 尽力转发到该地址，超时 1.5 秒，失败只记 debug；未设置时完全跳过，不访问默认地址。这会把真实私聊文本发到外部端点，只应指向你自己信任的本机/内网服务。

原修改版中直接写死的跨端模块绝对路径和本地转发地址已移除，避免把作者的机器布局带入公开包。

## 数据目录与隐私

包本身**不带**真实聊天、记忆、日记、用户数据、Cookie 或已配置的访问令牌；只有运行时代码。运行后，新增模块会在 `workspacePath` 下写入以下内容（相对于工作区根）：

| 路径 | 内容 |
|---|---|
| `emotion/v3/state.json`、`emotion/v3/history.jsonl` | 情绪当前状态与情绪事件历史。 |
| `emotion/urge/state.json`、`emotion/urge/history.jsonl` | 情绪过线/泄压与主动倾向状态。 |
| `experience/ledger.jsonl` | 共同经历账，含进站原话、发出的表达、自评、回应及表达关/预判事件；是其他模块的原料。 |
| `language/state.json`、`language/history.jsonl` | 用语本条目、阶段、回响、变体与变更历史。 |
| `memory-box/box.jsonl` | 记忆原料、事件、结论、私箱笔记与垃圾桶条目。 |
| `thoughts/book.jsonl` | 念头本。 |
| `heartbeat/history.jsonl` | 心跳/定时回合小账本。 |
| `body/state.json`、`body/history.jsonl` | 模拟状态节律与历史。 |
| `proactiveStateFile` 指向的文件（默认在 `workspacePath` 上一级的 `qq-setup/state/proactive.json`） | 免打扰截止时间与原因；与外部主动消息脚本共用的约定。 |

上游还把会话映射、媒体等放在 `mediaDir`（留空默认 `<DSH_HOME>/media/onebot`），并按上游选项保留 `chat-tails.json` 等运行文件；这些不是本包附带的用户数据。上下文预算计数只在本进程内存中，重启后重新计。

这些运行时文件是敏感数据：它们可能包含真实聊天原文、情绪自述、自写念头和关系信息。不要提交到仓库、发给模型服务之外的人或放进公开问题附件；限制目录权限，并在备份/删除前自行评估。若启用可选外部接口，数据还会按上节所述离开本机。

## 安全使用

这个修改版没有改掉上游的信任模型，原则是**只给管理员私聊用**：

- 在 `dsh-onebot` config 中明确 `adminUsers: ['<你的管理员QQ号>']`（或对应的环境变量，按上游说明），保持 `allowAllUsers: false`；`dmPolicy: 'open'` 在上游的语义是仅管理员私聊，也可改用 `dmPolicy: 'allowlist'` 并设置 `allowFrom`。
- 明确设置 `groupPolicy: 'disabled'`，不要开放群聊。上游默认 `groupPolicy: 'open'` 是面向所有群的；不开群就不要只依赖默认值。不要依赖 `requireMention` 来代替关闭群聊。
- reverse 模式必须设置非空的 `accessToken`，不要暴露到公网，默认只监听 `127.0.0.1`；确需跨机时再显式配置监听地址和防火墙。
- `allowAllUsers`、`napcatApiAllow: ['*']`、`injectEnabled` 等上游调试/高权选项不要用于生产。内置敏感内容审计只是辅助，不能代替权限隔离。
- 若不需要情绪过线后的主动唤醒，可先关闭 `emotionUrgeEnabled`；不需要记录类功能就逐项关闭对应的功能开关。不要通过把实际私密数据放进提示词或配置文件来「测试」。
- 定期检查 `workspacePath`、`mediaDir` 和可选外部端点的写入/读取权限。发现异常先停 DSH，再保存备份排查；不要把整份运行目录当成可公开的 issue 附件。

## 已知限制与兼容性

- 只对 **dsh-onebot-qq v0.12.1** 的实机修改基线整理；上游之后版本（整理时上游 main 已是更新的版本）未经兼容性验证，不保证能直接套用。
- 本轮没有启动真实 QQ bridge 或连接 NapCat；只做了静态语法检查和新增纯函数的离线冒烟检查。功能验证应先在隔离的测试 profile 进行。
- **心跳/日记/自检的调度本体不在本包。** `heartbeat.js` 只负责任务分类、记录和免打扰；真正按时触发、生成「每日日记」「每日自检」提示词以及相关管理工具由外部的 DSH 定时任务或配套脚本提供。若没有这些外部配置，心跳账本和分类不会自己创造定时任务。
- `dndHardGateEnabled` 默认开启，而 `readDndGate` 对状态文件缺失/损坏采用静音优先；不配好 `proactiveStateFile` 时，定时回合可能一直被拦。真实用户私聊仍可进入。这是有意的安全默认，也意味着必须配置才能正常使用定时主动消息。
- 节律/日期统计中的部分代码固定使用 `Asia/Shanghai` 时区（如心跳时段、情绪记录的按日统计）；跨时区部署前请评估或修改源码。`body.js` 是模拟状态，不是医疗或生理测量。
- 情绪阈值、主动概率、话术注入都只是提示与启发式；模型不保证照做。自动换会话依赖模型先遵守整理回合，且 token 估计取最近一次响应用量，可能偏高/偏低；大规模数据下没有在这里做性能或长期稳定性验证。
- 新增模块没有附带独立的 TypeScript 声明或上游 `dshx.contributes.tools` 清单更新；运行入口是 JS，类型/清单仍保留上游旧内容。上游包内 README/English README 也仍是上游说明，不反映陪伴层细节；请以本页、[CHANGES.md](CHANGES.md) 和实际源码为准。
- 可选的跨端摘要和外部显示端需要你自备适配器/服务；本包不包含作者原先的桌宠端、跨端实现或其中的数据。

维护范围是「尽力而为」，不提供上游兼容承诺或 SLA；遇到上游升级，建议把陪伴层拆成上游愿意接受的补丁或自己维护 fork，而不是反复手工覆盖。
