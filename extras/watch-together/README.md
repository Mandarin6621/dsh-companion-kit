# Watch Together · 陪看助手（可选组件）

一个**可选**的「陪看」小工具：你在浏览器里刷抖音，看到想一起看的视频，按一下快捷键（或点扩展里的按钮），把**当前这一条**的链接递给本机；本机下载原片、抽帧、用本地小模型看画面并转写声音，合成一份带时间戳的**文字稿**，再交给你的 AI 助手，让它陪你一起看、一起聊。

- 浏览器扩展：Manifest V3（Edge / Chrome 等 Chromium 浏览器）。
- 本地管线：Python 3.10+，FFmpeg，两个本地模型（自取权重，本仓库**不打包**）。
- 设计取向：**原片留本地，只有文字稿交出去**；**不按快捷键 / 不点按钮就不读页面**。

> 这是可选 extras，不是 DSH 本体，也不依赖 DSH 的某个特定版本。把「收到链接 → 跑管线 → 把文字稿喂给 AI」串起来的那层**宿主桥接**由你的助手/机器人自行提供，本仓库不含它；协议在下面写清楚了。

## 目录结构

```
extras/watch-together/
├── README.md                 本文件
├── requirements.txt          Python pip 依赖
├── .gitignore                忽略本地 config.json 与 work/ 运行数据
├── extension/                浏览器扩展（在 Edge/Chrome 里“加载解压后的扩展”时选这个目录）
│   ├── manifest.json         MV3 清单；只申请 douyin.com 主机权限
│   ├── background.js         service worker：连本机 WebSocket、按需抓当前标签页
│   ├── content.js            只在 www.douyin.com 待命的内容脚本（被问时才找视频链接）
│   ├── popup.html / popup.js 弹窗：连接状态、递当前这条、手动贴链接
│   └── options.html / options.js  扩展选项：配置本机 WebSocket 地址/端口
└── pipeline/                 本地看片管线（用你装有依赖的 Python 运行）
    ├── config.py             共用配置加载（CLI > 环境变量 > config.json > 默认值）
    ├── config.example.json   配置样例；复制成 config.json 后填写
    ├── watch_video.py        一站式入口：显存检查 → 抓取 → 抽帧/抽音频 → 转写 → 看画面 → 合成时间线
    ├── watch_local.py        MiniCPM-V-4-int4 批量读帧
    ├── transcribe_audio.py   faster-whisper large-v3-turbo 转写（16k 单声道 wav）
    ├── fetch_video.py        Playwright 按视频 ID/链接抓元数据与 mp4
    ├── compact_existing.py   旧版逐秒稿 → 变化点短版（新流程已内置，通常用不到）
    ├── download_model.py     可选：从 ModelScope 下载 MiniCPM-V-4-int4
    └── download_turbo.py     可选：从 ModelScope 下载 faster-whisper large-v3-turbo 的 CT2 权重
```

`pipeline/config.json`、`pipeline/work/`、`__pycache__` 等本地文件已被 `.gitignore` 忽略；**不要**把填了本机路径的 `config.json` 或运行产物提交进仓库。

## 它怎么工作（总览）

```
你在抖音刷到一条视频
        │  点扩展按钮 / 按快捷键（或把分享链接贴进弹窗）
        ▼
浏览器扩展 ──WebSocket（仅本机回环）──▶ 你的宿主桥接
                                          │  调用
                                          ▼
                       python pipeline/watch_video.py --url "<链接>"
                          1. 抓 video.mp4（或复用已有文件）
                          2. FFmpeg 抽 1fps 帧 + 16k 单声道 wav
                          3. faster-whisper 转写声音 → asr.txt
                          4. MiniCPM-V-4-int4 逐段读画面 → vlm/description.txt
                          5. 按秒合并 → combined_timeline.txt（文字稿）
                                          │  只把文字稿内容交给 AI
                                          ▼
                              你的 AI 陪看：读稿、陪你聊
```

**本仓库负责**：扩展递链接、管线把链接变成文字稿。
**宿主负责**：监听本机 WebSocket、收到链接后启动管线、把 `combined_timeline.txt` 的内容送进 AI、处理超时/回退。
扩展本身不会也不能执行本地脚本；没有本机桥接时，扩展只会在弹窗里显示「还没连上」。

## 安装

### 1. 浏览器扩展

1. 打开 Edge 的 `edge://extensions`（Chrome 用 `chrome://extensions`），开启「开发人员模式」。
2. 点「加载解压缩的扩展」，选择本目录下的 **`extension/`** 文件夹（不是上一级）。
3. 点扩展图标打开弹窗。默认连接 `ws://127.0.0.1:17321`；要换端口/地址，点弹窗里的「改地址」，或到扩展详情 →「扩展选项」，填 `ws://127.0.0.1:<端口>` 或 `ws://localhost:<端口>`。**只接受本机回环地址**（也支持 `wss://`）。
4. 快捷键：清单里建议了 **`Alt+Shift+Y`**（把当前抖音视频链接递给本机）。若与其他快捷键冲突或未生效，到 `edge://extensions/shortcuts`（Chrome 为 `chrome://extensions/shortcuts`）手动绑定 `grab-current`。
5. 首次使用后，在抖音页面点开一条视频，点扩展图标 →「递当前这条」即可；抓不到时弹窗里可以手动贴「分享 → 复制链接」得到的链接。

权限说明：

| 权限 | 用途 |
|---|---|
| `host_permissions: https://www.douyin.com/*` + 内容脚本 | 只在抖音页面待命，按需找当前视频链接 |
| `tabs` | 取当前激活标签页的 URL / 标题（只在触发时） |
| `scripting` | 内容脚本未就绪时，临时注入同一段提取函数兜底 |
| `storage` | 保存你在选项里设置的本机 WebSocket 地址 |

> 扩展不会请求任意网站的访问权，也不会向外部网络发送数据；它只连接你配置的本机回环 WebSocket。

### 2. 本地看片管线

环境要求：

- **Python 3.10+**（建议在 `pipeline/` 下建独立虚拟环境）。
- **FFmpeg**：`ffmpeg` 在 PATH 里，或在 `config.json` 的 `ffmpeg` 填可执行文件完整路径。
- **PyTorch + CUDA**：画面模型需要 CUDA 环境（按你的显卡/驱动从 pytorch.org 选对应 wheel）。`faster-whisper` 默认走 CPU int8，不占显存。
- **pip 包**（见 [`requirements.txt`](requirements.txt)）：`torch`、`torchvision`、`transformers`、`accelerate`、`timm`、`bitsandbytes`、`Pillow`、`numpy`、`faster-whisper`；抓取还需要 `playwright`、`requests`（`download_*.py` 只要 `requests`）。

Windows PowerShell 示例：

```powershell
cd extras\watch-together\pipeline
py -3.10 -m venv .venv
.\.venv\Scripts\python -m pip install -U pip
# 先按 https://pytorch.org/get-started/locally/ 的建议安装匹配 CUDA 的 torch/torchvision
.\.venv\Scripts\pip install -r ..\requirements.txt
.\.venv\Scripts\python -m playwright install chromium
```

> 需要登录态的抓取：`fetch_video.py` 使用 Playwright 的持久化浏览器配置目录（默认 `<work_dir>/browser-profile`）。如果遇到 `NO_DETAIL`，先运行 `python fetch_video.py <视频ID或链接> --headed`，在弹出的浏览器里手动登录一次，再跑 `watch_video.py`。登录 Cookie 只保存在本机 profile 里。若你想把抓取放进单独的 Python 环境，配置 `fetch_python` 指向它（那个环境需装 `requests` + `playwright` 及 Chromium）。

### 3. 模型权重（自取，不随仓库分发）

先把权重放到仓库之外的任意本机目录，再在 `config.json` 里用 `vlm_model` / `asr_model` 指向**目录**（目录里要有权重与 tokenizer 等文件，原样从上游下载即可）。

| 用途 | 模型 | 来源 | 许可（以官方模型卡为准） |
|---|---|---|---|
| 画面 | **MiniCPM-V-4-int4**（4.1B 视觉语言模型，int4） | OpenBMB：ModelScope `OpenBMB/MiniCPM-V-4-int4`，Hugging Face `openbmb/MiniCPM-V-4-int4`；GitHub `OpenBMB/MiniCPM-V` | **Apache-2.0**（上游模型卡 `license: apache-2.0`；权重与代码的许可说明见其 README 的 License 段） |
| 声音 | **faster-whisper large-v3-turbo**（CTranslate2 格式） | 原模型：OpenAI Whisper `large-v3-turbo`；转换示例：Hugging Face `mobiuslabsgmbh/faster-whisper-large-v3-turbo`，ModelScope `pengzhendong/faster-whisper-large-v3-turbo`；运行时：`SYSTRAN/faster-whisper` | OpenAI Whisper 为 **MIT**；faster-whisper 代码为 **MIT**；第三方转换仓库的许可与文件请核对对应模型卡 |

说明与注意：

- **本仓库不包含任何模型权重**，也不重新分发它们。请从官方仓库/模型卡下载，并遵守其许可与使用条款；许可证文本如有更新，以你下载时的上游页面为准。
- 可选的下载辅助脚本（自己决定何时运行，它们会联网下载）：
  ```powershell
  python pipeline\download_model.py "<本机模型目录>\MiniCPM-V-4-int4"
  python pipeline\download_turbo.py "<本机模型目录>\faster-whisper-large-v3-turbo"
  ```
  也可以使用 `huggingface-cli`、`modelscope` 等官方工具自行下载。
- MiniCPM-V-4 的权重依赖 `trust_remote_code=True` 执行模型目录自带的 Python 代码；请只使用可信来源的权重，并阅读其上游 README 对 `transformers` 版本/补丁的要求。不同 `transformers` 版本可能需要上游的兼容修复（例如 `all_tied_weights_keys` 或 processor 对特殊 token 的处理），本仓库不修改模型目录中的代码。

## 配置

**首次使用**：把 `pipeline/config.example.json` 复制为 `pipeline/config.json`，填好模型路径（`work_dir` 留空 = `pipeline/work/`）。也可以把 API key 之类的私密内容留在环境变量里；`config.json` 已被 `.gitignore` 忽略。

配置优先级（高 → 低）：**命令行参数 > 环境变量 > config.json > 内置默认值**。
配置文件路径：`--config <路径>`，否则环境变量 `WATCH_TOGETHER_CONFIG`，否则 `pipeline/config.json`。配置里的相对路径以 `pipeline/` 为基准。

| config.json 键 | 环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `python` | `WATCH_PYTHON` | 空 = 当前解释器 | 用来运行 `transcribe_audio.py` / `watch_local.py` 的 Python（要有 torch / transformers / faster-whisper 等） |
| `ffmpeg` | `WATCH_FFMPEG` | `ffmpeg` | FFmpeg 可执行文件路径或 PATH 里的命令名 |
| `fetch_python` | `WATCH_FETCH_PYTHON` | 空 = 同 `python` | 运行 `fetch_video.py` 的 Python（要有 requests / playwright；可与 `python` 同一环境） |
| `browser_profile` | `WATCH_BROWSER_PROFILE` | 空 = `<work_dir>/browser-profile` | Playwright 持久化浏览器配置目录（登录态存这里，别外传） |
| `fetch_headless` | `WATCH_FETCH_HEADLESS` | `true` | 抓取时是否无头；`false` 可看到浏览器并手动登录 |
| `vlm_model` | `WATCH_VLM_MODEL` | 必填 | MiniCPM-V-4-int4 权重所在**目录**；不改示例占位符会报 `CONFIG_ERROR` |
| `asr_model` | `WATCH_ASR_MODEL` | 必填 | faster-whisper large-v3-turbo 权重所在**目录** |
| `work_dir` | `WATCH_WORK_DIR` | 空 = `pipeline/work/` | 运行输出根目录（下载、缓存、浏览器 profile 都在这下面） |
| `busy_mib` | `WATCH_BUSY_MIB` | `2300` | **显存忙阈值**：`nvidia-smi` 报的已用显存（MiB）超过它就不启动本地方案；`--busy-mib` 可临时覆盖，`--force` 跳过 |
| `asr_device` | `WATCH_ASR_DEVICE` | `cpu` | faster-whisper 设备（`cpu` / `cuda`） |
| `asr_compute` | `WATCH_ASR_COMPUTE` | `int8` | faster-whisper 计算精度（`int8` / `int8_float16` / `float16` …） |
| `asr_language` | `WATCH_ASR_LANGUAGE` | `zh` | 转写语言；空串则让模型自动识别 |
| `asr_beam` | `WATCH_ASR_BEAM` | `5` | 转写 beam size |
| `vlm_chunk` | `WATCH_VLM_CHUNK` | `12` | 每个 VLM 段包含多少帧（1fps 下一帧约一秒）；显存紧就调小 |
| `vlm_slice` | `WATCH_VLM_SLICE` | `1` | MiniCPM `max_slice_nums`；越大细节越多、显存越高 |
| `vlm_max_new_tokens` | `WATCH_VLM_MAX_NEW_TOKENS` | `700` | 每段画面描述的最大生成 token 数 |
| `vlm_device` | `WATCH_VLM_DEVICE` | `cuda:0` | 画面模型 `device_map` |
| `vlm_dtype` | `WATCH_VLM_DTYPE` | `bfloat16` | 画面模型 torch dtype（需为 `torch` 支持的 dtype 名） |
| `vlm_attn_implementation` | `WATCH_VLM_ATTN_IMPLEMENTATION` | `sdpa` | 传给 `AutoModel.from_pretrained` 的 attention 实现 |

补充：

- 请求画面模型的提示词可以用环境变量 `WATCH_PROMPT` 覆盖，或给 `watch_local.py --prompt-file <文件>`；默认提示词要求它只描述看到的画面、抄字幕、标秒数、不脑补。
- 显存阈值以「**已用**显存」计，不是剩余量；请按你机器上平时其他程序的占用调整。MiniCPM-V-4-int4 实际峰值取决于 `vlm_chunk` / `vlm_slice`、分辨率、驱动与显卡，**本仓库不写死也不保证某个显卡型号**。显存紧时优先减小 `vlm_chunk`、`vlm_slice`，或用 `--no-frames` 只做声音转写。
- 没有 `nvidia-smi` 的机器上显存忙检查会返回 `None` 并放行（不阻止运行）；`--force` 可完全跳过检查。
- `pipeline/config.example.json` 里的 `<本机路径>` 是占位符，不是真实路径；请替换再使用。

## 运行流程与输出

### 一站式：`watch_video.py`

```powershell
# 先 cd 到 pipeline 目录，用装有依赖的 Python 运行
python watch_video.py --url "https://www.douyin.com/video/<视频ID>"
python watch_video.py --id <视频ID>
python watch_video.py --url "<链接>" --out "<本机输出目录>"
python watch_video.py --dir "<已有视频目录，含 video.mp4>" --skip-fetch
python watch_video.py --url "<链接>" --no-frames        # 仅声音转写（跳过画面模型）
python watch_video.py --id <视频ID> --keep-media         # 保留音频、帧与抓取响应
```

步骤与退出码：

| 步骤 | 做什么 |
|---|---|
| 0 | 显存检查（`busy_mib`）；已用显存超阈值 → 直接**退出码 3**（`BUSY`），不启动任何模型 |
| 1 | `fetch_video.py` 抓元数据 + `video.mp4` 到输出目录；目录已有足够大的 `video.mp4` 时复用（`--recrawl` 强制重抓） |
| 2 | FFmpeg 抽 `fps=1` 帧到 `frames1/`，抽 16k 单声道 `audio.wav` |
| 3 | `transcribe_audio.py`（faster-whisper，默认 CPU int8）→ `asr.txt`，每行 `[起-止] 文本` |
| 4 | `watch_local.py`（MiniCPM-V-4-int4，默认 `vlm_chunk=12`、`vlm_slice=1`）→ `vlm/chunk_XX.txt`、`vlm/description.txt`、`vlm/stats.json` |
| 5 | 两路按秒对齐 → `combined_timeline.txt`（合并连续重复秒的短版）+ `combined_timeline_full.txt`（逐秒完整稿） |

- 退出码：`0` 成功；`2` 参数/配置错误；`3` 显存忙（`BUSY` / `BUSY_AFTER_ASR`）；其他非零来自抓取/转写/画面子进程。
- 显存保护在步骤 0 与 ASR 之后各查一次（用 `--force` 跳过）。
- 默认成功后清理 `audio.wav`、`frames1/` 和抓取响应 `resp_*.json`；**`video.mp4` 原片留在输出目录**（原片留本地）。`--keep-media` 保留上述中间文件。`asr.txt`、`vlm/`、两份 timeline 始终保留，便于复查。
- 输出目录优先级：`--dir` > `--out` > `<work_dir>/watch-<视频ID>`。
- 合成时间线**不写入本机输出目录路径**；`combined_timeline.txt` 就是推荐交给 AI 的**唯一**文本产物。

单独调用（调试或自定义流程时）：

```powershell
python fetch_video.py <视频ID或链接> [--out 目录] [--headed]
python transcribe_audio.py audio.wav asr.txt [--device cpu] [--compute int8] [--language zh]
python watch_local.py --frames-dir frames1 --out vlm [--chunk 12] [--slice 1]
python compact_existing.py <旧版逐秒 combined_timeline.txt>
```

`compact_existing.py` 只用于处理旧版留下的逐秒稿：把 `[012s]` 行合并为变化点短版，并先把逐秒原文保存为 `combined_timeline_full.txt`（非默认文件名则 `*_full.txt`）；若输入里已经出现合并后的 `[a-b s]` 范围行（疑似处理过），会拒绝修改以免丢数据。新流程已经内置合并，通常不需要它。

### 扩展 ↔ 本机桥接协议（宿主需要实现）

扩展连接的本机 WebSocket 默认 `ws://127.0.0.1:17321`（在扩展选项里改，仅限回环地址）。协议就是 JSON 文本帧；**没有**任何外部中继。

扩展 → 本机：

| `type` | 何时发 | 字段 |
|---|---|---|
| `hello` | WS 连上时 | `role: "watch-together-extension"`, `version` |
| `ping` | 每 20 秒 | —（保活） |
| `link` | 用户点了「递当前这条」/ 按了快捷键 / 贴了手动链接 | `url`；可选 `videoId`、`title`、`via`（`location`/`query`/`overlap-link`/`ancestor-link`/`attr:*`/`fallback-location`/`manual`）、`trigger`（`button`/`shortcut`/`manual`）、`at`（毫秒时间戳） |
| `grab-result` | 回应本机发来的 `grab` | `requestId`、`ok`、`url`、`videoId`、`title`、`via`；失败时 `ok:false`、`reason`（`not-douyin` / `extract-failed` / …） |

本机 → 扩展：

| `type` | 字段 | 说明 |
|---|---|---|
| `grab` | `requestId`（必填） | 让扩展去读**当前激活的抖音标签页**，并把链接作为 `grab-result` 回传。宿主应当只在用户明确说「看这条 / 把当前这条给我看」时才发它。 |

宿主桥接的最小伪代码：

```
WS 服务监听 127.0.0.1:<port>
收到 type == "link" 且 url 是抖音链接：
    启动  <python> pipeline/watch_video.py --url <url> --out <本次输出目录>
    成功（退出码 0）→ 读取 <输出目录>/combined_timeline.txt 文本 → 作为文字稿交给 AI 陪看
    失败 / 退出码 3 / 超时 → 见「回退设计」
可选：聊天里收到「看当前这条」→ 向扩展发 {"type":"grab","requestId":"..."} → 等 grab-result
```

建议宿主：对同一视频做去抖（避免连按重复排队）；给单次管线设超时（如 10–12 分钟，按机器性能调整）；只把 `combined_timeline.txt` 的**文本内容**交给 AI（不要把整个目录、原片或 `resp_*.json` 一并送出）；按 `combined_timeline.txt` 的格式向模型说明 `[000s]` = 视频秒数，`画面/字幕:` 是 VLM 抄写（可能有错字），`声音:` 是 ASR（可能听错）。本仓库不含具体宿主桥接实现，你可以用 DSH 的工具、机器人插件或任意本地脚本把它接上。

## 回退设计

本组件是「锦上添花」的可选项，任何一环失败都应退回你原本的陪看方式（让 AI 直接用浏览器/阅读工具读链接，或只让用户自己描述）。建议宿主按下面的顺序处理：

| 情况 | 怎么发现 | 回退 |
|---|---|---|
| 本机桥接没启动 / 端口不对 | 扩展弹窗显示「还没连上本机桥接」 | 检查 `ws://127.0.0.1:17321` 与扩展选项；此时不读页面、不报错重试风暴即可 |
| 当前标签页不是抖音视频，或页面结构变了抓不到链接 | `grab-result` 的 `reason` 为 `not-douyin` / `extract-failed`，或弹窗按钮提示 | 在弹窗里手动贴「分享 → 复制链接」的链接；仍不行就让 AI 走旧办法 |
| 显存忙 | `watch_video.py` 退出码 **3**（`BUSY` / `BUSY_AFTER_ASR`） | 不要抢显卡：直接告诉用户「现在显卡忙，这次先不本地看」，让 AI 用旧的浏览/阅读方式看链接，或等会儿再试 |
| 模型文件缺失 / 依赖没装 / 抓取失败 / 子进程非零 | 退出码非 0、stderr 的 `CONFIG_ERROR` / `MISSING_DEPENDENCY` / `NO_VIDEO` / `NO_DETAIL` | 提示用户修配置；本次会话回退旧办法。不要反复重试同一个失败命令 |
| 管线跑太久 | 宿主自己设的超时 | 杀掉子进程（并通知用户），回退旧办法 |
| 画面模型跑不起来 / 显存紧但 ASR 能跑 | 宿主可以选择降级 | 重新用 `watch_video.py --no-frames`（复用已有 `video.mp4`，只出 `asr.txt` + 合成时间线）；只有声音稿，质量会下降，要向用户说明 |
| 完全不想/不能本地看 | — | 不启用本扩展即可；DSH/助手原有功能不受影响 |

管线本身**不会**自动切换到在线模型或外部服务；回退是宿主的职责，本仓库只保证失败时给出明确退出码/错误信息，不偷偷上传。

## 隐私与数据边界

- **不按快捷键不动**：扩展只在（a）你点弹窗里的按钮、（b）按快捷键 `grab-current`、（c）你在弹窗手动贴链接，或（d）本机桥接转达你的明确请求发来 `grab` 时，才去读当前激活的抖音标签页并取链接。平时只维持一条到本机回环地址的 WebSocket，发 `hello` / `ping`；不轮询页面、不读浏览历史、没有内容采集逻辑，也不向任何外部网络发送数据。
- **只读抖音**：内容脚本匹配 `https://www.douyin.com/*`；抓取前还会再检查当前标签页是 `https://www.douyin.com/`。其它网站不会注入我们的脚本（`scripting` 兜底注入也只对通过检查的抖音标签页执行）。
- **WebSocket 只连本机**：选项里只接受 `ws://127.0.0.1:<port>` / `ws://localhost:<port>`（或 `wss://` 的同一回环主机）。链接不会经扩展发到外网。
- **本机桥接需自保**：扩展限制的是「只连回环地址」，但本机 WebSocket 本身没有额外鉴权；能访问该端口的本机程序都可以连接，并可能触发 `grab`。请让桥接只监听 `127.0.0.1`、不要转发或暴露到局域网/公网；只在你能控制的本机环境使用（必要时自己加 token / 白名单校验）。
- **原片留本地**：`fetch_video.py` 把 `video.mp4`、抓取响应、帧、音频、转写稿都写在你的 `work_dir`/输出目录。管线不调用任何第三方模型 API，也不上传你的内容；它只访问抖音的页面/视频（抓取所需）和你指定的本地模型目录。只有你（宿主）把 `combined_timeline.txt` 的**文本**交给 AI 时，文字稿才会离开本机。
- **文字稿可能包含视频里的信息**：`combined_timeline.txt` 含画面描述、屏幕字幕、口播转写，可能带有人名、联系方式、位置等视频中的内容；`fetch_video.py` 的 stdout 会打印标题/作者/热评，`resp_*.json` 可能含评论与昵称。这些默认都不应该提交进仓库或外发。若你的 AI 是云端服务，文字稿会发给该服务——介意的话请改用本地模型，或不要使用本功能。
- **本地运行数据的清理**：默认成功后删除 `audio.wav`、`frames1/`、`resp_*.json`；保留 `video.mp4` 原片与文字稿。想彻底清理可删除对应输出目录；想保留帧/音频调试时用 `--keep-media`。浏览器 profile（默认 `<work_dir>/browser-profile`）可能含抖音登录 Cookie，属于敏感数据，不要外传或提交。
- **扩展权限**：只有 `tabs`、`scripting`、`storage` 与 `https://www.douyin.com/*`；不申请 `<all_urls>`、不申请下载/剪贴板等额外权限。手动粘贴链接是你自己的输入，宿主在调用管线前应再做一次「是不是抖音链接」的校验。

## 脱敏与相对源版本的取舍

- 扩展按通用名 **「Watch Together · 陪看助手」** 重写界面与文案；移除了个人昵称/称呼，消息类型统一改为中性的 `watch-*`，函数与注释里的个人前缀一并去掉。
- 本地管线里原本硬编码的：Python 解释器路径、FFmpeg 绝对路径、两个模型目录、临时输出目录、浏览器配置目录、GPU 显存忙阈值等，全部改为 `config.json` / 环境变量 / 命令行参数（见上面配置表），并提供 `config.example.json`。
- 硬编码的显存忙阈值（原来是直接写死的 2300）现在可配；不再写某个本机显卡型号、显存占用实测或任何测试视频内容/文案。
- 合成时间线的文件头不再写输出目录绝对路径，避免文字稿把本机目录带出去。
- 抓取脚本不再引用个人浏览器 profile 或特定环境变量中的私有 Python 路径；默认 profile 放在 `work_dir/browser-profile`，可自己指定。
- 新增了关闭弹窗 XSS 的安全写法（状态文本一律用 `textContent`）与手动链接的「未连接」反馈。
- **未搬运**：源目录里的运行日志（`*.log`）、`__pycache__`、原始 README（含个人环境与测试内容，已按本 README 重写）；`debug_vlm.py`、`debug_vlm2.py` 是一次性排障脚本，硬编码了本机模型/帧路径且只服务特定调试，未纳入。`download_model.py`、`download_turbo.py` 已改成带 `--repo`、目标目录参数并把个人路径去掉后保留（可选工具，运行才联网）。`fetch_video.py`、`watch_local.py`、`transcribe_audio.py`、`compact_existing.py` 保留并做了配置化/小修。

## 已知限制与注意

- 抖音页面结构、接口字段可能变化；抓不到时请先走弹窗手动链接/`--headed` 登录，或回退旧办法。`resp_*.json` 解析依赖接口里出现 `aweme_detail`、`comments` 这些字段。
- MiniCPM-V-4-int4 是本地视觉模型，字幕抄写/画面描述可能有错字、漏看；faster-whisper 也可能听错。两路合并是互补，不是逐字准确。
- VLM 需要 CUDA（默认 `vlm_device=cuda:0`）；纯 CPU 会很慢且可能需要改 `vlm_device`/`vlm_dtype`，本仓库未验证 CPU 画面推理。
- 本仓库整理时未联网验证上游许可文本/下载 API 的当前状态；`download_*.py` 的 ModelScope 接口若变化，请改用官方工具下载权重。
- 本仓库不包含宿主桥接实现；扩展单独安装后不会自己启动管线。需要按上面的协议与 `watch_video.py` 对接。
