# 隔离试装与验证报告

- 测试日期：**2026-12-25**（Asia/Shanghai）
- 被测版本：提交 `4e76538`（工作树干净）
- 测试机：Windows；Node.js v24.21.0；Python 3.15.0；已安装 DeepSeek Harness **0.3.0-rc.4**
- 性质：开源前的一次**离线**隔离试装。本报告不含真实账号、昵称、token、Cookie、聊天或机器路径；提到的 QQ 号、token、端口、目录都是测试用的假值或泛称。

## 结论一览

| 范围 | 结果 |
|---|---|
| 在仓库外克隆并操作 | 通过：本地克隆，无联网下载；副本在工作结束时 `git status` 仍干净 |
| `tools/` 示例预览（情绪/节律/情绪条/表达关/用语本/经历账/心跳） | 通过：14 条示例命令全部退出 0，输出与虚构示例一致；`examples/` 未被改写 |
| `selfcheck` / `emotion-shadow` / `session-memory` / `cost-scan` | 通过：在示例的临时副本或空档案上运行，退出 0；只写指定的临时输出 |
| **真实 DSH 宿主挂载（全新隔离 profile）** | **通过**：`mounted` → `OneBot connected` → `bridge ready`，30 秒心跳探针有应答 |
| 假 OneBot 11 回环握手（极简 WebSocket 假桩，不接 QQ） | 通过：仅本机回环、假 token；不连 NapCat，不涉及真实 QQ |
| 陪看 Python 语法 / 帮助 / 缺依赖报错 | 通过：8 个 `.py` 全部 `ast.parse` 成功；缺依赖为友好的 `MISSING_DEPENDENCY`、退出 2 |
| 陪看浏览器扩展静态检查 | 通过：16 项检查全过（清单权限、文件、4 个 JS 语法等） |
| 真实 QQ 收发 | **未做**：没有闲置 QQ 号，不碰实机 QQ、NapCat 与已有进程 |
| 真实 LLM 调用 / 真实对话回合 | **未做** |
| 真实模型推理（陪看 VLM / ASR） | **未验证**：本机没有模型权重，也没有装齐重依赖；按要求不下载 |
| 真实浏览器加载扩展、扩展↔宿主桥接 | **未做**：只做静态检查；仓库本身也不含宿主桥接 |
| 经包管理器的全新依赖安装（`dsh plugin add` / pnpm） | **未做**：离线要求下没有跑会联网的安装；依赖从本机已有 profile 复制 |

一句话：**离线模块和真实 DSH 宿主的“装得上、挂得住、连得上假通道”已实际验证；“真的收到 QQ 消息并走完一轮模型回答”仍未验证。**

## 隔离方式与边界

1. **仓库副本**：用本地 `git clone` 把仓库克隆到仓库外的隔离目录，所有命令都在副本里执行；只在最后把本报告写回原仓库 `docs/`。未做 `git commit` / `push`。
2. **不碰实机数据**：没有写入、覆盖或删除实机 DSH 的数据；没有执行真实 QQ 的启动脚本；没有停止/重启任何已有进程；没有联网下载模型、依赖或访问抖音。没有使用实机 QQ 的 DSH 端口、QQ 适配端的 3001 端口或桌宠端口作为测试端口。
3. **DSH 独立 home**：DSH 自带的 `dsh-home-paths` 按 `$DSH_HOME` → `~/.dsh` 的顺序解析 home（`resolveDshHome`）。本次把 `$DSH_HOME` 和 `$DSH_AGENTS_HOME` 都指向隔离目录，并清掉从父环境继承的 `DSH_PROFILE*` / `DSH_SESSION_ID` / `DSH_WEB_URL` 等变量。
4. **新 profile**：在隔离 home 下新建 profile `iso-companion`（自定义名，非内置模板）。它的 `dsh.profile.bundles` 为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`dsh-onebot-qq`。配置写的是假 QQ `100000001`、假 token、回环假 OneBot 地址 `ws://127.0.0.1:64449`，数据/媒体/免打扰状态全部落在隔离目录；Web 服务只监听 `127.0.0.1:64450`。
5. **依赖怎么来的（重要限制）**：因为没有网络，没有执行 pnpm / `dsh plugin add`。做法是从本机已有 profile 的 `node_modules` 复制依赖（**不含** `dsh-onebot-qq` 和无关的 `envoy-dsh`），再把克隆副本里 `plugin/dsh-onebot-qq` 整包（113 个文件）放到隔离 profile 的 `node_modules/dsh-onebot-qq`。DSH 自带的 peer 依赖由宿主解析。所以这是“**全新隔离 home + 新 profile**”，**不是**“全新依赖树从零安装”的验证。
6. **基线快照**：测试前后各记录一次实机相关进程（PID、父进程、命令行哈希）、监听端口和 `~/.dsh` 关键目录的哈希/元数据，用来核对没有变化。快照放在隔离目录，不随仓库发布。

## 一、离线工具：通过

在克隆副本根目录执行（`--config examples/preview.config.json`；`dataDir` 指向虚构的 `examples/workspace`）。

### 示例预览（14/14 退出 0）

| 命令目的 | 实际看到的关键结果 |
|---|---|
| `emotion.cjs --digest 2026-12-23` | “情绪轨迹（2026-12-23，共 4 条记录）”：自评 3 条 + 自动观察 1 条 |
| `emotion.cjs --digest 2026-12-24` | 共 1 条记录 |
| `emotion.cjs --audit --date 2026-12-23` | 自动观察 6 颗、自评记录、需求/调节统计；关系“亲近 0.514”，其余 0.500 |
| `body.cjs` | 四个模拟变量：精力 0.83 / 困倦 0.20 / 想说话 0.15 / 兴致 0.68（随运行时刻衰减，仅当时值）；“来消息 9 / 发出 10 / 心跳 7 次” |
| `urge.cjs history` | 最高情绪“没有冒头”；档位正常（主动基准 60%）；7 条 `heartbeat_roll` |
| `gate.cjs recent --n 3` | 显示 2 笔判断（“等”的“偏”、“回”的“准”），各带经过与对账 |
| `gate.cjs stats` | 共 2 笔：回 1 / 等 1 / 收 0；已对账 2：准 1 / 偏 1 |
| `ledger.cjs stats` | **39 条记录、10 段经历**（`episode.opened` 10、`feeling.recorded` 5、`expression.sent` 10、`inbound.received` 1、`response.received` 7、`gate.decided` 2、`lookout.predicted` 1、`gate.reviewed` 2、`lookout.reviewed` 1） |
| `ledger.cjs audit --date 2026-12-23` | 5 段经历；账本感受与情绪历史编号对得上 |
| `language.cjs status` | **6 条**：整句原话 2、图式 1、习惯 1、情绪调姿态 1、反例 1；全部“常用”；用过 3 次；回响 2 条；听过区 1 条 |
| `language.cjs list --all` | 6 条逐条展开，含强度、来路、场合、回响 |
| `language.cjs heard` | 1 条听过区条目，标“存疑” |
| `language.cjs audit` | 6 条审计通过；列出最近 2 条“管用”回响 |
| `heartbeat.cjs --audit --days 3` | 12-23 有记录 3 次、12-24 有记录 4 次、12-25 0 次；三天合计应醒 30 次、有记录 7 次（发出 2、沉默 5），缺记录只提示“可能到点没醒” |

另：11 个工具（含 `cost-scan.cjs`）的 `--help` 全部退出 0。全部预览结束后，克隆副本的 `git status --porcelain` 为空，`examples/` 没有变化——预览确实是只读的。

### 临时副本 / 空档案上的工具

- **`selfcheck.cjs`**：没有直接跑 `examples/workspace`，而是复制到隔离临时目录后，用临时配置的绝对 `dataDir` 运行。退出 0，只写出副本的 `selfcheck/_data/2026-12-25.json`（约 2.7 KB）。摘要中：经历账 39 条、记忆箱“共 61 条”、情绪历史 7 条、用语本 6、日记 1 篇、预判 1 次、表达关 2 条；用量一节在空会话档案下为 0。
  - 读法提醒：这里的“记忆箱共 61 条”是 `memory-box/box.jsonl` 的**全部行数**（含 30 条原料、10 条事件更新、3 条结论、3 条私箱笔记、垃圾桶/取用等记录），不是 61 个独立事件或记忆；与示例 README 的“30 条原料、10 个事件、3 条结论”不矛盾。
- **`emotion-shadow.cjs`**：用 `--out` 指到隔离目录，退出 0；报告写“重放历史：7 条事件（自动观察 10 次、自评 5 次）”，未改状态。
- **`session-memory.cjs selftest`**：`session-memory selftest OK: build+search+role+show, reasoning/system excluded`，退出 0（自测在临时目录里完成）。
- **`session-memory.cjs build`（空档案目录）**：退出 0，`sessionsIndexed: 0`，只写了配置指向的临时数据目录。
- **`cost-scan.cjs`（空档案目录 + `--json`）**：退出 0，无用量输出。

## 二、真实 DSH 宿主挂载：通过（用假 OneBot）

### 1. 组合检查

在隔离 home 下运行 `dsh --profile iso-companion --dump-config`，退出 0；输出中能看到：
- `dsh-onebot-qq` bundle 提供的一行 `id: dsh-onebot`、`name: dsh-onebot-qq`；
- bundle 的 `cordis.patch.yml` 带来的 `onebot-settings-remote` 行；
- 我们在 profile `cordis.patch.yml` 里写的假配置。

DSH 在隔离 profile 下生成了空的 `cordis.yml`（223 字节）——正常行为，没碰实机。

### 2. 启动与日志

用已安装的 DSH CLI 入口（与 `dsh.cmd` 相同的 Electron-as-Node 方式）启动：

```
dsh --profile iso-companion --no-open --host 127.0.0.1 --port 64450
```

（隔离环境；`DSH_HOME` 指向隔离目录。）标准输出共 6 行、标准错误为空，关键行按原样摘录（路径/token 做了泛化）：

```
[dsh-onebot] starting (mode=forward, media=<隔离目录>/media/onebot-iso, admins=1, trace=off)
[dsh-onebot] mounted (mode=forward, media=<隔离目录>/media/onebot-iso, admins=1, trace=off)
[dsh-onebot] OneBot connected
[dsh-onebot] meta event; bot QQ: 100000001; lifecycle
dsh web: http://127.0.0.1:64450/?token=<已省略>
[dsh-onebot] bridge ready (0 resumed chat(s))
```

即：真实 DSH 宿主加载了克隆副本里的插件，插件完成 `mounted`，连上回环的假 OneBot，并发出 `bridge ready`。

### 3. 假 OneBot 那侧看到了什么

极简 Node 假桩只做四件事：监听 `127.0.0.1:64449`、检查 `Authorization: Bearer <假 token>`、接受帧、回一个 lifecycle 元事件。它**不会**、也没有连接任何 QQ/NapCat。日志显示：

- 连接来自 `127.0.0.1`，假 token 匹配；
- 插件回发了 `meta_event/lifecycle`（`self_id=100000001`，假）；
- 之后约每 30 秒收到一次 `get_status` 心跳探针（观察窗口内 2 次，均被假桩以 OneBot `status: ok` 应答）；
- 没有发送过真实消息，没有收到过真实消息事件，没有调用 LLM。

### 4. 写入边界

隔离 home 下只多了 DSH 自己生成的 `.anonymous-user-id`、`.credentials.yaml`（隔离 home 内新生成的 browser-session 授权，**不是**实机凭据）、`storages/workspace.json`，以及 profile 的 `cordis.yml`；工作区里没有业务数据文件（`bridge ready (0 resumed chat(s))` 与之一致）。日志、媒体目录、工作区目录都在隔离目录下。

### 5. 关闭与核对

测试结束后只结束了本次启动的两个进程（隔离 DSH 和假 OneBot；终止前按命令行里的隔离目录标记确认过）。之后：

- 测试端口不再监听，未留下带隔离标记的进程；
- 实机监听端口的属主没变，关键常驻进程的 PID、命令行哈希与基线一致（包括 QQ 机器人的 DSH 宿主、QQ 适配端、桌宠/桌宠桥接、桌面端宿主）；
- 期间实机 qqbot 一直在运行，`~/.dsh` 的 `profiles/qqbot`（11 个非 `node_modules` 文件）、`memory-vault`（16 个文件）、`logs`（3 个文件）的 SHA-256 与基线完全一致；`media/onebot` 的会话映射、`sessions` 里 2 个会话归档、`storages` 里 2 个会话缓存有变动——这些对应仍在运行的实机会话（本次测试会话本身就跑在实机 qqbot 里），属于实机运行中的正常写入，隔离进程的 `DSH_HOME` 全程只指向隔离目录。没有发现隔离测试在实机目录留下新文件。

## 三、陪看组件：静态通过；运行未验

### 已经实际做的

- **Python AST**：对 `extras/watch-together/pipeline/` 的 8 个 `.py` 逐个 `ast.parse`（不写 `__pycache__`），全部成功。
- **`--help`**：`watch_video.py`、`watch_local.py`、`transcribe_audio.py`、`fetch_video.py`、`compact_existing.py`、`download_model.py`、`download_turbo.py` 全部退出 0。下载脚本只看了帮助，**没有运行**。
- **缺依赖/缺配置报错**（本机没有 torch/torchvision/transformers/accelerate/timm/bitsandbytes/faster_whisper/playwright/requests；Pillow、numpy 在；FFmpeg 可找到。没有安装任何东西）：
  - 直接用 `config.example.json` 跑 `watch_video.py --id <假ID>` → 退出 2，`CONFIG_ERROR: 配置项 asr_model 还是示例占位符…`；
  - 把两个模型目录指向隔离目录里的**空目录**再跑 → 退出 2，经抓取子进程报 `MISSING_DEPENDENCY: No module named 'requests'`，父进程打印 `FAILED(2)`（没有 traceback，也没联网）；
  - `transcribe_audio.py --model <空目录> <不存在的wav>` → 退出 2，`MISSING_DEPENDENCY: No module named 'faster_whisper'`（在读取音频之前就报）；
  - `watch_local.py --model <空目录> --frames-dir <含1个假 jpg 的目录>` → 先 `FRAMES 1`，再退出 2，`MISSING_DEPENDENCY: No module named 'torch'`；
  - `fetch_video.py <假ID> --out <隔离目录>` → 退出 2，`MISSING_DEPENDENCY: No module named 'requests'`（另有提示装 requests/playwright 和 chromium）。
  - 结论：错误信息可读、退出码 2 与 README 的约定一致；重依赖缺失时会明确报 `MISSING_DEPENDENCY` 而不是崩溃。
- **浏览器扩展静态检查**：16 项全过。`manifest_version: 3`；`permissions` 恰为 `tabs/scripting/storage`；`host_permissions` 与 content script 都只匹配 `https://www.douyin.com/*`；有 `background.service_worker`、弹窗、选项页、`grab-current` 快捷键；清单引用的文件都存在；两个 HTML 无远程脚本；4 个 JS 通过 `node --check`。JS 里的 URL 字面量只有 `ws://127.0.0.1:17321`（默认本机桥接）等回环写法与抖音页面地址，没有看到外部上报端点。

### 没有验证

- 没有把扩展加载进真实浏览器（Edge/Chrome）测试 service worker、权限弹窗或快捷键；
- 没有运行真实的视频抓取、FFmpeg 转码、faster-whisper 转写、MiniCPM-V-4 读帧或时间线合成（无权重、缺重依赖、且不允许联网）；
- 没有实现/测试“收到链接 → 跑管线 → 把 `combined_timeline.txt` 交给 AI”的宿主桥接（仓库不含它）。

## 四、未验证与后续建议

1. **真实 QQ 收发**：没有闲置 QQ 号，未连真实 OneBot 11 实现（NapCat 等），未发/收任何 QQ 消息。要补需要测试账号 + 隔离 NapCat。
2. **真实 LLM 回合**：没有给隔离 profile 配置模型凭据、没有发提示，也没验证提示注入、`qq_*` 工具的实际注册与调用、自动换会话、情绪/记忆/用语本等陪伴层在真实回合里的落盘。本次只证明了“宿主加载 + 通信桩握手 + 心跳”。
3. **从零依赖安装**：没跑 `dsh plugin add`、pnpm 或任何联网安装；依赖是从本机已有 profile 复制的。所以“按 README 第 1 步先装上上游 v0.12.1，再整包替换”的上游准备环节仍需在可联网的干净环境补测。
4. **模型与扩展**：真实模型权重、真实推理质量、真实浏览器扩展加载与向本机 WebSocket 递链接，均未验证。
5. **跨平台**：只在 Windows 测试机上跑过；README 已写明部分脚本为 PowerShell、核心仅“预期可跨平台”，本次没有改变这一结论。

### 测试中发现的小坑（非阻断，未改代码）

- `selfcheck` 的“记忆箱 共 N 条”是文件行数（见上），和示例 README 的语义计数口径不同。已在 `tools/README.md` 的 selfcheck 小节补一句口径说明：这是 `box.jsonl` 的全部行数，不是独立事件或记忆的条数。
- `watch_video.py` 会先校验模型目录是否填写，再走到子进程报缺依赖：新使用者可能先看到 `CONFIG_ERROR` 而不是 `MISSING_DEPENDENCY`。这是校验顺序，不是故障；两边错误都清楚。
- 离线安装路径这次靠复制已有 `node_modules` 才完成；如果只按“干净机器”理解，这不算完整试装。建议公开发布前再用能联网的干净 VM 走一次上游安装 + 替换，并用真实账号做一轮真正的收发。

本次没有发现需要修改的源码 bug；没有改任何插件逻辑或工具逻辑。

## 后续变更（2026-12-25 晚补记）

本报告记录的是提交 `4e76538` 时点的试装结果，以上结论在写报告时属实。之后到 v0.1.0 预览版发布前，仓库只做了这些不影响试装结论的变动：重写根 README 并补配图（`docs/assets/` 三张自制 SVG）、新增公开离线冒烟测试（`tests/`，四组全过，见 [tests/README.md](../tests/README.md)）、新增 `CHANGELOG.md`、根 `LICENSE` 版权署名改为 `Mandarin6621`、插件包 `package.json` 删除未随包发布的上游 `scripts` 段落。插件功能代码、工具脚本与示例数据未改（另把 `lib/media.js` 里一处注释中的适配端名字改成泛称，逻辑没动）。本报告列出的「未验证」项目前仍未验证。
