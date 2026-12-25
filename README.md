# DSH Companion Kit · DSH 陪伴套件

给 **DeepSeek Harness（DSH）** 的 QQ 机器人通道加一层「陪伴」：让接进 QQ 的 AI 助手不只回话，还能慢慢记住共同经历、有会起伏的情绪底色、开口前自己掂量分寸、有自己的念头，会主动想找你说话，每晚写日记，每天做一次自检。

> **状态：整理中（2026-12-25 起草，第一批已入仓）。**
> 插件层、通用工具脚本、可选陪看组件、模板、模块文档与《养鱼手记》已整理进本仓库，并做过离线语法检查和脱敏扫描。2026-12-25 另做过一次[离线隔离试装](docs/isolation-test.md)：工具预览通过，真实 DSH 在全新隔离 profile 里能挂载插件并连上假 OneBot；**真实 QQ、真实 LLM、模型推理与浏览器扩展仍未验证，不保证开箱即用；仓库目前仍是私有，尚未公开发布。**
> 建议先看 [docs/README.md](docs/README.md) 了解全貌。

## 它是什么

一套搭在 DeepSeek Harness（DSH） 与 [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot)（QQ 通道插件）之上的模块和工具，外加一份「怎么养」的思路。

一句话：**别人养的是会回话的机器人，我们试着养的是一个会惦记、会长记性、有自己脾气的小伙伴。**

## 它不是什么

- 不是 DSH 本身，也不是 QQ 通道插件本身——那两样是别人的开源，见 [NOTICE.md](NOTICE.md)。
- 不是「一键生成女友/男友」的角色扮演包；性格模板是一张空白纸，名字、脾气和记忆由养它的人自己定。
- 不包含作者任何真实的聊天记录、记忆、日记或个人配置。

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
| 自由心跳（heartbeat） | 不靠打卡的主动觉醒时刻：想找你说话就开口，不想就安静 |
| 日记（journal） | 每天自己写的一篇纯文本（.txt）日记，按中文排版习惯分段缩进 |
| 每日自检（selfcheck） | 每天看一眼各模块健康，写一份简短日志和一条具体建议 |
| 状态节律（body state） | 模拟的精力、困倦、兴致、想说话程度，只是语气底色，不是命令 |

### 可选组件：陪看（watch-together）

浏览器扩展 + 本地看片管线：按一下快捷键，把正在刷的抖音视频递给本机；本机以「抽帧 + 本地小视觉模型看画面 + 声音转写」合成一份文字稿，再交给你的助手用自己的口吻陪你评。

## 目录结构

```
templates/          空白模板：通用性格提示词、日记样例、示例配置
tools/              配套 CLI 脚本：情绪/状态节律/表达关/用语本/经历账/会话记忆/每日自检/用量扫描
plugin/             陪伴层插件：基于 dsh-onebot-qq v0.12.1 的修改版 + 模块与安装说明 + 改动概览
extras/watch-together/   可选组件：陪看浏览器扩展 + 本地看片管线
docs/               模块说明 modules.md、《养鱼手记》、文档索引
examples/           全是虚构数据的示例（阿澈×小满）
```

各部分入口文档：[tools/README.md](tools/README.md)、[plugin/README.md](plugin/README.md)、[extras/watch-together/README.md](extras/watch-together/README.md)、[docs/README.md](docs/README.md)。

## 依赖

- Windows（部分维护脚本为 PowerShell；核心模块预期可跨平台运行，尚待验证）
- DeepSeek Harness（DSH）（DSH）及一个可用的 profile
- [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot) v0.12.1 + OneBot 11 实现（如 NapCat）
- Node.js 22+（脚本使用内置模块为主）
- 可选陪看：Python 3.10+、FFmpeg、本地模型权重（自行获取）

## 路线图

- [x] 骨架、许可证、致谢
- [x] 搬出第一批通用工具并去掉硬编码路径 / 账号 / 称呼（见 tools/README.md 的依赖说明）
- [x] 整理插件层（基于 dsh-onebot-qq v0.12.1 的修改版，见 plugin/README.md 与 CHANGES.md）
- [x] 可选陪看组件（扩展 + 看片管线；宿主桥接部分见其 README 的说明）
- [x] 《养鱼手记》与模块文档
- [x] 空白数据模板与更多虚构示例
- [x] 离线隔离试装（工具预览、真实 DSH 宿主 + 假 OneBot 挂载；见[隔离测试报告](docs/isolation-test.md)）
- [ ] 真实账号端到端验证、从零依赖安装与文档复查
- [ ] 私有仓库复查后公开

## 维护与反馈

这是个业余整理的项目，做出来是**分享**：分享一套我们觉得有意思的养法，不是来营业，也不是给自己揽活。

- 用的时候有问题或想法，欢迎在 GitHub 上开 Issue 或提 PR；能回就回，忙起来或不会的也可能放着，不承诺响应时限和售后。
- 只走 GitHub，不留私人联系方式。提问题时别贴 token、Cookie、QQ 号、聊天原文、记忆或日记内容；给版本、复现步骤和脱敏后的日志片段就好。
- 这是基于 dsh-onebot-qq v0.12.1 的修改版，不是上游官方版本；上游更新后可能要重新适配，升级前先备份。
- 软件按 MIT「原样」提供，不附带担保。喜欢就拿去养自己的小伙伴，改好了愿意分享回来很欢迎；不想折腾也完全没关系。

## 许可与致谢

- 本项目自己写的这一层：**MIT License**（见 [LICENSE](LICENSE)）。软件按「原样」提供，不附带任何明示或暗示的担保。
- 上游与第三方：见 [NOTICE.md](NOTICE.md)。特别感谢 [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot)（BSD-3-Clause）与 DeepSeek Harness。

欢迎使用、修改、提 issue 与 Pull Request；维护尽力而为。
