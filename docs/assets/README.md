# 配图说明（docs/assets/）

这里三张图都是本仓库自己用代码手写的 SVG，配色是蓝发小鲸鱼那套深海蓝；不含任何真实聊天截图、头像、QQ 号、私人图片或第三方素材。中文用系统自带黑体，离线也能看。

| 文件 | 用在哪 | 画了什么 |
|---|---|---|
| [`banner.svg`](banner.svg) | 根 README 顶部、仓库门面 | 一条戴水柱的小鲸鱼 + 标题「给接进 QQ 的 AI 助手，加一层慢慢长大的陪伴」+ 五个小标签。1200×300。 |
| [`architecture.svg`](architecture.svg) | 根 README「它长什么样、怎么运转」 | 运转示意图：QQ → OneBot 11 → DSH 宿主里的 `plugin/` 陪伴层（各模块、提示词注入、模型、回复与换会话）→ 工作区数据与只读 CLI；右侧是外部调度壳（不在包）、可选陪看（extras）与本地数据说明。实线框 = 本仓库包含，虚线框 = 你自备 / 不在包内。1280×940。 |
| [`demo-cli.svg`](demo-cli.svg) | 根 README「先看一眼跑起来是什么感觉」 | 一扇终端窗，节选三条对全虚构示例「阿澈 × 小满」跑的只读命令输出：`ledger.cjs stats`、`language.cjs status`、`emotion.cjs --digest 2026-12-23`。数值与文案来自实际输出，长行有删节，图下已注明「节选 · 全部来自虚构示例」。1240×560。 |

## 为什么不用真实截图

真实的 QQ 聊天、情绪记录、记忆和日记是私人的，不应该为了门面公开。想让人看清它跑起来什么样，用仓库里那份全虚构的「阿澈 × 小满」示例就够了；图里的输出也能自己复现（见 [`examples/README.md`](../../examples/README.md) 与 [`tests/README.md`](../../tests/README.md)）。

## 改了图之后怎么查看效果

SVG 是文本，直接改 `docs/assets/*.svg` 即可。想本地看一眼，任何浏览器都能直接打开；如果装了 Microsoft Edge，也可以用无头模式导出一张 PNG 自检（只读源文件，临时文件别提交）：

```powershell
& 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' --headless=new --disable-gpu --hide-scrollbars `
  --window-size=1280,940 --user-data-dir="$env:TEMP\svg-preview-profile" `
  --screenshot="$env:TEMP\architecture.png" (Resolve-Path docs/assets/architecture.svg)
```

`demo-cli.svg` 里做预览节选的三条命令都在仓库根目录运行；输出若随示例或工具版本变化，记得同步更新图里的数字与文案，并保持「节选」标注。架构图里的模块和箭头以 `plugin/README.md` 与源码为准：外部调度壳、陪看宿主桥接都**不在本包内**，图里一直用虚线区分。
