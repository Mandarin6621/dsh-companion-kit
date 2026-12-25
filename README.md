![DSH Companion Kit · DSH 陪伴套件](docs/assets/banner.svg)

# DSH Companion Kit · DSH 陪伴套件

[![License: MIT](https://img.shields.io/badge/License-MIT-2ea44f?style=flat-square)](LICENSE)
![Status: v0.1.0 preview](https://img.shields.io/badge/status-v0.1.0%20preview-f59e0b?style=flat-square)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-3c873a?style=flat-square)
![Platform: Windows tested](https://img.shields.io/badge/platform-Windows%20tested-0078d4?style=flat-square)
![Channel: QQ OneBot 11](https://img.shields.io/badge/channel-QQ%20OneBot%2011-12b7f5?style=flat-square)

给 **DeepSeek Harness（DSH）** 的 QQ 机器人通道加一层「陪伴」：让接进 QQ 的 AI 助手不只回话，还能慢慢记住共同经历、有会起伏的情绪底色、开口前自己掂量分寸、有自己的念头，会主动想找你说话，每晚写日记，每天做一次自检。

> **状态：v0.1.0 预览版（2026-12-25）· 早期预览，不保证开箱即用。**
> 适合愿意读文档、自己动手试的人。插件层、通用 CLI 工具、可选陪看组件、空白模板、全虚构示例、模块文档与《养鱼手记》都在本仓库。
> 离线冒烟测试与一次[隔离试装](docs/isolation-test.md)已通过：在全新隔离 profile 里，真实 DSH 能挂载插件并连上回环假 OneBot 走到 `bridge ready`。**真实 QQ 收发、真实大模型回合、真实本地模型推理、真实浏览器扩展加载仍未验证。**
> 更新内容见 [CHANGELOG.md](CHANGELOG.md)；它到底试到哪一步，见 [隔离试装与验证报告](docs/isolation-test.md) 和 [tests/README.md](tests/README.md)。

## 它长什么样、怎么运转

![运转示意图：QQ → OneBot 11 → DSH 宿主里的陪伴层插件 → 提示词与模型；右侧是外部调度与可选陪看，底部是工作区数据与只读工具](docs/assets/architecture.svg)

> 实线框是本仓库包含的部分；虚线框需要你自备，或不在本包内。箭头是数据与触发方向，不是承诺的自动化程度。

先看一眼跑起来是什么感觉。下面是用仓库里**全虚构的示例**（阿澈与小满）跑只读命令的节选，不连 QQ、不碰真实数据：

![只读预览节选：经历账、用语本、情绪轨迹的虚构示例输出](docs/assets/demo-cli.svg)

## 它是什么

一套搭在 DeepSeek Harness（DSH）与 [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot)（QQ 通道插件）之上的模块和工具，外加一份「怎么养」的思路。

一句话：**别人养的是会回话的机器人，我们试着养的是一个会惦记、会长记性、有自己脾气的小伙伴。**

- **宿主是 DSH**：插件装在 DSH 的 profile 里，由 DSH 加载；CLI 工具只依赖 Node.js。
- **目前只接了 QQ 一条通道**：具体是 OneBot 11 协议（如 NapCat）。内核里的情绪、记忆箱、念头本、用语本、表达关是通用的文件与命令行工具，但主动找你、心跳这些围着 QQ 通道来；别的聊天平台没有适配，也没有验证过。
- **内核与插件是分开的**：`plugin/` 是长在 QQ 通道上的陪伴层；`tools/` 是只读查看、审计、自检的配套 CLI；`extras/watch-together/` 是独立的可选陪看组件。

## 它不是什么

- 不是 DSH 本身，也不是 QQ 通道插件本身——那两样是别人的开源，见 [NOTICE.md](NOTICE.md)。本仓库插件层是 **dsh-onebot-qq v0.12.1 的修改版**，不是上游官方。
- 不是「一键生成女友/男友」的角色扮演包；性格模板是一张空白纸，名字、脾气和记忆由养它的人自己定。
- 不提供模型、不代管账号、不替任何人托管数据；包里**不包含**作者真实的聊天记录、记忆、日记、密钥或个人配置。
- 不是开箱即用、经过完整生产验证的产品；验证边界如实写在下面，没验证的就是没验证。

## 模块一览（对外名）

| 模块 | 做什么 |
|---|---|
| 情绪系统（emotion） | 会随相处起伏的情绪底色；念头拨动的情绪分量更轻，涨得缓、落得快 |
| 记忆箱（memory box） | 有凭证的记忆与结论；暂时不想惦记的回忆可放进「垃圾桶」，日后被线索碰醒 |
| 念头本（thoughts） | 自己冒出来、有点想说的话；可不经过自动流程，只由自己决定是否记一笔 |
| 经历账（ledger） | 共同经历的连续流水，供回忆与对账 |
| 用语本（phrasing） | 从相处里学到的说法、使用场合与回响；先在新芽位试用，用顺了才成为习惯 |
| 表达关（expression gate） | 开口前的小小自检：读全了吗、真想这么说吗、要不要先等一等或收一收 |
| 预判（lookout） | 拿不准时望一眼眼前这一步，事后拿真实结果对账 |
| 自由心跳（heartbeat） | 不靠打卡的主动觉醒时刻：想找你说话就开口，不想就安静。定时调度本体不在本包内 |
| 日记（journal） | 每天自己写的一篇纯文本（.txt）日记，按中文排版习惯分段缩进 |
| 每日自检（selfcheck） | 每天看一眼各模块健康，写一份简短日志和一条具体建议 |
| 状态节律（body state） | 模拟的精力、困倦、兴致、想说话程度，只是语气底色，不是命令，也不是真实生理测量 |

每个模块的用途、数据放在哪、开关默认值、提示词要注意什么，详见 [docs/modules.md](docs/modules.md)；为什么这样养，见 [docs/养鱼手记.md](docs/养鱼手记.md)。

### 可选组件：陪看（watch-together）

浏览器扩展 + 本地看片管线：按一下快捷键，把正在刷的抖音视频递给本机；本机以「抽帧 + 本地小视觉模型看画面 + 声音转写」合成一份文字稿，再交给你的助手用自己的口吻陪你评。

它单列在 [extras/watch-together/](extras/watch-together/README.md)：需要自备 Python 3.10+、FFmpeg 与模型权重；**把文字稿交给助手的那段宿主 WebSocket 桥接需自备，未随包发布**，属于可选半成品，不影响插件层本体。

## 目录结构

```
plugin/                 陪伴层插件：基于 dsh-onebot-qq v0.12.1 的修改版 + 安装说明 + 改动概览
tools/                  配套 CLI：情绪/状态节律/情绪条/表达关/用语本/经历账/心跳/自检/会话记忆/用量
extras/watch-together/  可选陪看：浏览器扩展 + 本地看片管线 + requirements
templates/              空白模板：通用性格提示词、日记样例、真实扁平字段配置示例、各模块空白数据
examples/               全虚构示例「阿澈 × 小满」+ 只读预览配置，可直接跑 CLI
docs/                   模块手册、养鱼手记、隔离试装报告、配图
tests/                  离线冒烟测试：不联网、不连 QQ、不碰真实数据
```

各部分入口文档：[tools/README.md](tools/README.md)、[plugin/README.md](plugin/README.md)、[extras/watch-together/README.md](extras/watch-together/README.md)、[docs/README.md](docs/README.md)、[templates/README.md](templates/README.md)、[examples/README.md](examples/README.md)、[tests/README.md](tests/README.md)。

## 快速开始

### 第 0 步：只想看看它能不能跑（不装 DSH，几分钟）

需要 Node.js 22+（实测 v24.21.0，含 zstd 支持）和 git。在 Windows PowerShell、macOS 或 Linux 的终端里：

```bash
git clone https://github.com/Mandarin6621/dsh-companion-kit.git
cd dsh-companion-kit

# 1) 一次跑完仓库自带的离线冒烟测试（不联网、不碰真实数据）
node tests/run-all.mjs

# 2) 用全虚构的示例试几条只读命令，感受一下它记录了什么
node tools/emotion.cjs --config examples/preview.config.json --digest 2026-12-23
node tools/ledger.cjs --config examples/preview.config.json stats
node tools/language.cjs --config examples/preview.config.json status
```

预期：`tests/run-all.mjs` 四组全过（插件纯模块 47/47、配置默认值全部通过、CLI 与示例 29/29、陪看扩展静态检查 16/16）；示例命令输出与 [examples/README.md](examples/README.md) 描述一致。**这些命令只读，不会改 `examples/`**。想换自己的文字试，把 `examples/workspace` 复制到临时目录，再按 [templates/README.md](templates/README.md) 配。

如果只做到这里，已经能看清代码结构、数据长什么样、工具怎么查——不用先有一台跑着 QQ 机器人的机器。

### 第 1 步：真的装进你的 DSH（QQ 通道）

> 先读 [plugin/README.md](plugin/README.md) 的「安装」「配置」「安全使用」。这一层是**手动覆盖**的派生包：`dsh plugin ... add` 拉到的同名包是上游版本，不会包含本仓库的陪伴层改动。**先备份，先在隔离的测试 profile / 测试账号里试，别拿你在用的唯一 profile 直接开刀。**

1. **准备上游环境。** 按上游 [mario841859784/dsh-onebot](https://github.com/mario841859784/dsh-onebot) **v0.12.1** 的说明，让目标 DSH profile 先跑通 v0.12.1 的 QQ 通道及其依赖和挂载。需要：Windows（部分脚本为 PowerShell）、一个可用的 DSH profile、一个 OneBot 11 实现（如 NapCat）、一个有权限的 QQ 号。本包不含 `node_modules`，也不是通过 npm 单独发行的包。
2. **停掉 DSH，备份原插件目录。** 目标是 `<DSH_HOME>/profiles/<profile>/node_modules/dsh-onebot-qq`，把整个原目录复制到别处备份。
3. **整包替换。** 在仓库根目录把 `plugin/dsh-onebot-qq/` 完整复制到上述位置（目录名保持 `dsh-onebot-qq`）。`package.json`、`LICENSE`、`cordis.patch.yml` 要一起保留；不要用 npm 去安装这个目录。
4. **配置。** 上游已有的 profile 挂载与 `dsh-onebot` config 继续用；从 [templates/config.example.json](templates/config.example.json) 和 [templates/README.md](templates/README.md) 开始填。至少先确认：`adminUsers` 只填自己的管理员 QQ 号、`allowAllUsers: false`、`groupPolicy: 'disabled'`、`workspacePath` 指向一个你拥有且**绝不提交到公开仓库**的目录；`proactiveStateFile` 想用主动消息时显式配好（默认的免打扰闸宁可静音）。陪伴层开关默认值见 [plugin/README.md](plugin/README.md#配置以源码为准)。
5. **启动与验证。** 重启后看日志：出现 `mounted`、`OneBot connected`、`bridge ready` 说明宿主加载了插件、通道握手完成——这是隔离试装已经验证到的程度。真实 QQ 收发和模型回合**尚未由本项目实机验证**，请先用自己的测试账号观察；异常就停掉 DSH，用第 2 步备份恢复整个目录。

### 第 2 步（可选）：配陪看

按 [extras/watch-together/README.md](extras/watch-together/README.md) 准备 Python 3.10+、FFmpeg 与模型权重，加载 `extras/watch-together/extension` 里的浏览器扩展；宿主的 WebSocket 桥接要自己接。没装重依赖时管线会给出 `MISSING_DEPENDENCY` 并退出 2（静态检查过，真实推理未验证）。

## 验证到什么程度

我们尽量把「真跑过」和「没跑过」分开写：

| 范围 | 结果 | 证据 |
|---|---|---|
| 插件层纯模块（情绪/节律/经历账/表达关/用语本/念头本/记忆箱/心跳账/DND/预判/上下文预算） | 通过：47 项断言 | `node tests/plugin-smoke.mjs`；在临时目录用假数据读写 |
| 插件入口 `Config` 默认值 | 通过：宿主桩下真实导入，陪伴层关键开关默认值逐一核对 | `node tests/host-config-check.mjs` |
| CLI 工具与全虚构示例 | 通过：11 个 `--help`、14 条只读预览、`session-memory selftest`、`selfcheck` 在临时副本运行，`examples/` 全程哈希一致 | `node tests/tools-smoke.mjs` |
| 陪看扩展静态检查 | 通过：MV3、权限范围、引用文件、4 个 JS 语法，共 16 项 | `node tests/watch-extension-check.cjs` |
| 真实 DSH 宿主挂载（全新隔离 profile + 回环假 OneBot） | 通过：`mounted` → `OneBot connected` → `bridge ready`，心跳探针有应答 | [docs/isolation-test.md](docs/isolation-test.md) |
| 陪看 Python 语法 / 缺依赖报错 | 通过：8 个 `.py` 语法解析成功，缺依赖友好报错退出 2 | 同上 |
| **真实 QQ 收发** | **未做**：没有闲置测试账号，不碰实机 QQ 与 NapCat | — |
| **真实大模型回合、工具注入与提示词效果** | **未做**：隔离试装没配模型凭据、没发真实提示 | — |
| **真实本地模型推理、真实浏览器加载扩展与宿主桥接** | **未验证**：无权重、未装重依赖、宿主桥接不在包内 | — |
| **从零联网安装依赖（`dsh plugin add` / pnpm）** | **未做**：隔离试装用的是从已有 profile 复制的依赖 | — |

一句话：**离线模块、配置和真实 DSH 宿主的「装得上、挂得住、连得上假通道」已经实际跑过；「真收到 QQ 消息并走完一轮模型回答」还没验证。** 完整记录与边界见 [隔离试装与验证报告](docs/isolation-test.md)。

## 已知边界与兼容性

- **早期预览，只有一条通道**：目前面向 DSH 的 QQ（OneBot 11）机器人，不是 DSH 全平台通用插件。别的聊天平台、DSH 桌面端会话里不会自动出现这些功能。
- **上游版本**：基于 `dsh-onebot-qq` **v0.12.1** 整理；整理时上游已发布到 v0.14.0（适配更新的 DSH）。本包没有合并上游新版本，也不保证能直接套用到更新版本；具体引擎范围看 [plugin/dsh-onebot-qq/package.json](plugin/dsh-onebot-qq/package.json)，升级与混装注意事项见 [plugin/README.md](plugin/README.md)。
- **测试环境**：只在 Windows 上实际跑过。隔离试装环境为 Node.js v24.21.0、DSH 0.3.0-rc.4；`tools/` 用 Node 内置模块、预期可跨平台，但没在 macOS / Linux 实测。`session-memory.cjs` 与 `cost-scan.cjs` 需要带 zstd 的 Node 22+（建议直接 24）。
- **调度本体不在包里**：真正按时触发「自由心跳 / 每日日记 / 每日自检」的是外部的 DSH 定时任务或你自己的脚本；`heartbeat.js` 只负责记录、分类与免打扰闸。没有这些外部配置，它不会自己创造定时任务。
- **陪看是半成品**：扩展与看片管线给了，宿主桥接没给，模型权重要自备。
- **修改版非上游官方**：`plugin/dsh-onebot-qq` 是派生修改版，沿用上游包名与目录名只为让 profile 按原入口加载；它不随 npm 发布，也不应被当成上游 v0.12.1 原版。
- **一次性 vs 长期**：没有做大规模数据下的性能与长期稳定性验证；隐私与权限请按 [plugin/README.md](plugin/README.md) 的安全建议自行把关。

## 维护与反馈

这是个业余整理的项目，做出来是**分享**：分享一套我们觉得有意思的养法，不是来营业，也不是给自己揽活。

- 用的时候有问题或想法，欢迎在 GitHub 上开 Issue 或提 PR；能回就回，忙起来或不会的也可能放着，不承诺响应时限和售后。
- 只走 GitHub，不留私人联系方式。提问题时别贴 token、Cookie、QQ 号、聊天原文、记忆或日记内容；给版本、复现步骤和脱敏后的日志片段就好（顺手跑一下 `node tests/run-all.mjs` 贴结果最有用）。
- 这是基于 dsh-onebot-qq v0.12.1 的修改版，不是上游官方版本；上游更新后可能要重新适配，升级前先备份。
- 软件按 MIT「原样」提供，不附带担保。喜欢就拿去养自己的小伙伴，改好了愿意分享回来很欢迎；不想折腾也完全没关系。

## 更新记录与路线图

当前版本 **v0.1.0 预览版（2026-12-25）**，改动见 [CHANGELOG.md](CHANGELOG.md)。

- [x] 骨架、许可证、致谢、脱敏与公开前复查
- [x] 搬出第一批通用工具并去掉硬编码路径 / 账号 / 称呼
- [x] 整理插件层（基于 dsh-onebot-qq v0.12.1 的修改版）
- [x] 可选陪看组件（扩展 + 看片管线；宿主桥接未含）
- [x] 《养鱼手记》与模块文档、空白数据模板、全虚构示例
- [x] 离线冒烟测试、隔离试装、配图与快速开始
- [ ] 真实账号端到端验证、从零依赖安装（受环境所限，还没有条件做，暂无时间表）

## 许可与致谢

- 本项目自己写的这一层：**MIT License**，Copyright (c) 2026 Mandarin6621（见 [LICENSE](LICENSE)）。软件按「原样」提供，不附带任何明示或暗示的担保。
- 上游与第三方：见 [NOTICE.md](NOTICE.md)。特别感谢 [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot)（BSD-3-Clause）与 DeepSeek Harness。上游原有代码及其修改版仍按 BSD-3-Clause 分发，上游许可与版权声明保留在 [plugin/dsh-onebot-qq/LICENSE](plugin/dsh-onebot-qq/LICENSE)。

欢迎使用、修改、提 Issue 与 Pull Request；维护尽力而为。
