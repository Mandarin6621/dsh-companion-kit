# 模板与示例入口（`templates/`）

| 文件 / 目录 | 用途 |
|---|---|
| [`config.example.json`](config.example.json) | 陪伴层的**真实扁平配置**示例：复制到 DSH profile 的 `dsh-onebot` config 里，按占位符替换。 |
| [`data/README.md`](data/README.md) | 空白数据模板：各模块在 `workspacePath` 下的空状态 / 空账；怎么用、哪些不要手填。 |
| [`diary-sample.txt`](diary-sample.txt) | 日记排版样张（不是 JSON，不是状态文件）。 |
| [`persona-template.md`](persona-template.md) | 人设 / 系统提示词骨架，按需要自己写。 |

## `config.example.json` 是真配置，不是草稿

文件里的顶层键都是 `plugin/dsh-onebot-qq/lib/index.js` 的 `Config` 实际声明、`plugin/README.md` 配置表列出的字段。旧版草稿里的 `owner`、`companion`、`paths.*`、`modules.*`、`watchTogether.*` 不会生效，已经删掉；**日记、每日自检、自由心跳的定时**不在这个插件配置里，它们靠 DSH 定时任务 / 提示词，参数不在这里配。陪看（watch-together）用自己的配置。

使用前至少替换：

- `botQQ`：机器人自己的 QQ 号（字符串）。
- `adminUsers`：管理员 QQ 号列表（字符串数组）；示例是占位符，不是真实号码。
- `workspacePath`：一个**专用的空目录**，所有陪伴数据（见 [`data/README.md`](data/README.md)）都相对它。
- `mode` / `url` / `accessToken`：连接 OneBot 用。示例是 `forward` + 本机默认 `ws://127.0.0.1:3001`、空 token；按你的部署改。选 `reverse` 时 `accessToken` 不能为空（插件启动时会检查）。
- `proactiveStateFile`：留空时解析为 `<workspacePath>/../qq-setup/state/proactive.json`。**文件缺失或损坏时定时回合会按静音优先被拦下**；可把 [`data/_optional/proactive.json`](data/_optional/proactive.json) 复制到该路径，或之后用 `/dnd` 生成。
- `dmPromptFile`：可选。填好人设文件后，可以把路径写在这里（私聊附加设定）；也可以走 DSH 的 agent 预设 / 系统提示词。没有 `companion.personaTemplate` 这种字段。

示例刻意选了保守的访问设置：`dmPolicy: "open"`（在上游语义里等于仅管理员私聊）、`groupPolicy: "disabled"`、`allowAllUsers: false`、`requireMention: true`。不要随便打开 `allowAllUsers` 或群聊。

配置里的陪伴层开关全是真实的布尔键，默认 `true`：

| 开关 | 管什么 |
|---|---|
| `emotionEnabled` | 情绪系统（含每回合提示、`qq_feel`） |
| `slowLayerEnabled` / `relationLayerEnabled` | 情绪的慢层 / 关系慢变量 |
| `emotionUrgeEnabled` | 情绪条与过线自唤醒 |
| `ledgerEnabled` | 共同经历账 |
| `memoryBoxEnabled` | 记忆箱 / 垃圾桶 / `qq_memory` |
| `thoughtBookEnabled` | 念头本 / `qq_thought` |
| `languageEnabled` | 用语本 / `qq_language` |
| `gateEnabled` | 表达关 / `qq_gate` |
| `lookoutEnabled` | 预判 / `qq_lookout` |
| `heartbeatLedgerEnabled` | 心跳小账本与任务分类 |
| `dndHardGateEnabled` | 免打扰期间对定时回合的硬闸 |
| `bodyEnabled` / `bodyCouplingEnabled` | 状态节律 / 它与情绪的联动 |

完整说明以 [`../plugin/README.md`](../plugin/README.md) 的「配置（以源码为准）」为准；`tools/` 有自己单独的 [`../tools/config.example.json`](../tools/config.example.json)（`dataDir` 指到同一个工作区即可）。JSON 不能写注释，所以字段说明写在这里。多数开关不写时默认就是 `true`；想一键停用某块再显式设为 `false`。

## 空白数据模板与示例

- 空白数据：[`data/README.md`](data/README.md)。
- 全虚构示例：[`../examples/README.md`](../examples/README.md)（阿澈与小满，纯日常、健康、简短，不含真实聊天 / 账号 / 私人信息）。
