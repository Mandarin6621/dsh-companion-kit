# 全虚构示例：阿澈与小满

> **这里的一切都是编的。** 阿澈、小满、三天里的对话、情绪、念头、记忆、日记、会话编号和消息编号，全部是为演示编出来的，没有取自任何真实聊天、账号、昵称、事件或私人信息；如有雷同纯属巧合。不要往这个目录里加入真实内容，也不要把它当成自己的数据目录。

这套示例覆盖仓库里陪伴层的主要数据文件，字段按源码核对，由各模块自己的写入方法（以及桥接器写心跳账时的字段形状）生成，和实际运行落盘的结构一致。可以整目录复制去试，也可以整目录删掉。

- **阿澈**：虚构的使用者，普通人，上班、会累，也愿意把小事讲出来。
- **小满**：虚构的助手，说话简短，会记挂人，也会在说话前多停半拍。
- 时间：2026-12-22 晚到 2026-12-24 深夜（Asia/Shanghai）。数据里 ISO 时间是 UTC，`localTime` 是东八区。
- 会话 `private:demo-ache`、消息 `demo-m-001`、`demo-hb-1223-0930` 等都是虚构占位，不是任何真实 QQ 号或消息号。

## 三天里发生了什么

| 日期 | 情节 | 留下的东西 |
|---|---|---|
| 12-22 晚 | 阿澈加班到很晚，路过面馆吃了一碗加蛋的馄饨。小满替他觉得暖，劝他别亏待自己。 | 第一次自评（温暖、欣慰）；一次自动观察（“饿了”触发心疼/担心）；深夜心跳选择沉默。 |
| 12-23 上午 | 早安、太阳不错；小满在自由心跳里主动搭了一句，提醒他趁太阳好走两步；中午他说拖了两天的表交了。 | 一句被说出口的念头；一条整句原话被用上、收到“管用”回响；一条上午主动发出的心跳和一条下午的沉默。 |
| 12-23 晚 | 他忽然问“你是不是对谁都用这种语气回话”。小满委屈又发虚，还是把话说明白；他随后道歉。 | 委屈/担心的自评、表达关“回”、一次预判；“等”与“偏”的小账；道歉后被哄到的自动观察；温暖/欣慰/感激；关系往“亲近”动了一点。一条待核对的结论后来改判。 |
| 12-24 | 早上心跳提醒他带伞（他傍晚还是忘带伞淋了雨）；他说屋檐下有只像小面包的橘猫；他说想收阳台的旧花盆，小满嘴上说要等，还是没忍住先给了主意。 | 一条惦记带伞的私箱笔记被放进垃圾桶、被“忘带伞”这句来话碰醒；一次 `trash.noticed`；被逗笑的自评；一次 `recall`；三条结论、三条私箱笔记、一条“偏”的对账；一篇日记。 |

共 `39` 行经历账、`10` 段经历（含两段由心跳主动开口开始的经历）。

## 目录

```
examples/
  README.md                   ← 本文件
  preview.config.json         ← tools/ 的只读预览配置（dataDir 指到 examples/workspace）
  workspace/
    emotion/v3/{state.json,history.jsonl}
    emotion/urge/{state.json,history.jsonl}
    body/{state.json,history.jsonl}
    language/{state.json,history.jsonl}
    experience/ledger.jsonl
    heartbeat/history.jsonl
    memory-box/box.jsonl
    thoughts/book.jsonl
    diary/2026-12-24.txt
```

`workspace/` 的目录形状与真实 `workspacePath` 一致。`preview.config.json` 只给 `tools/` 用，**不是**插件配置；插件真正认的配置见 [`../templates/README.md`](../templates/README.md)。

## 各文件里能看到什么

- **情绪 `emotion/v3/`**：`history.jsonl` 里有 5 条 `feel`（自评）和 2 条 `observe`（本地规则自动观察）。12-23 晚的委屈/担心带了元情绪、冲动、评价、需要、确定度、调节办法；他道歉的“对不起”被自动观察接住后，又有一条温暖/欣慰/感激的自评。`state.json` 里有逐颗的小账 `tranches`、快/慢两层、`needsTally`、`relation`（亲近约 0.5146，其余 0.5）、`relationLog`、`sensitivityLog` 和 `recent`。情绪会随时间衰减，所以直接用 `--digest <日期>` 看当时最稳。
- **情绪条 `emotion/urge/`**：`history.jsonl` 有 7 条 `heartbeat_roll`（每次自由心跳掷一次要不要主动），对应七次自由心跳。这三天最高情绪没到过 75，所以 `state.json` 的 `above` 是空数组、`lastWakeAt` 为 `null`；**过线叫醒、泄压（vent）没有发生**，这里没有那类记录。
- **用语本 `language/`**：6 个条目——2 条整句原话、1 条带空槽的图式、1 条习惯、1 条情绪调姿态、1 条反例；都已到“常用”。其中 3 条被真的用上（`useCount: 1`）；一条整句原话和一条图式各收到一次“管用”回响。另有 1 条听过区条目（“慢慢来，比较快”，只有一个孤例，所以标“存疑”）。`history.jsonl` 有 12 行：6 条 `add`、3 条 `use`、2 条 `feedback`、1 条 `heard-add`。
- **经历账 `experience/ledger.jsonl`**：10 段经历，包含 `episode.opened`、`inbound.received`、`response.received`、`expression.sent`、`feeling.recorded`，以及表达关与预判写进来的 `gate.decided` / `gate.reviewed`（2 组：一次“回”对账“准”，一次“等”对账“偏”）和 `lookout.predicted` / `lookout.reviewed`（1 组，对账“准”）。两段主动开口的经历来自 `expression.sent` 自动开段。**它是唯一底稿，不要手改；记忆箱按行号同步它。**
- **记忆箱 `memory-box/box.jsonl`**：同步出 30 条原料、10 个事件；10 个事件在 12-24 晚上补了短名、`what`、在场的人、`about`（跟什么有关）和冷热标记（“一碗加蛋的馄饨”“语气那句问话”标了 `hot: true`）。3 条结论：两条“有效”、一条仍“待核对”；其中一条原来挂在“他是不是对我失望了？”上，阿澈道歉后追加了 `改判`，旧说法仍在账上。3 条私箱笔记，其中“惦记带伞”的那条被 `trash.thrown` 放进垃圾桶，后来被阿澈的“今天下小雨，忘带伞，淋了一点。”碰醒（`trash.woken`，撞上的线索是“带伞”），并在 18:36 记了一次 `trash.noticed`；另有一条 `recall.used`（用“小面包”取用回忆）。在 12-25 中午看，10 个事件都还在 72 小时内，所以都属于近事箱；箱位会随时间重新计算。
- **念头本 `thoughts/book.jsonl`**：5 行，3 条念头。一条“太阳好想叫他出去走两步”被标成“说过了”；一条“他今晚问语气那句话…”后来“放凉了”；一条“旧花盆要不要先问问他舍不舍得”还开着。文件只追加，状态由回放得出。
- **心跳 `heartbeat/history.jsonl`**：8 条。12-22 23:30 沉默；12-23 09:30 发出、13:30 沉默、21:30 沉默；12-24 09:30 发出、13:30 沉默、23:20 日记（`taskType: "diary"`，没发消息）沉默、23:30 沉默。两条发出的消息（`demo-hb-1223-0930`、`demo-hb-1224-0930`）在经历账里也各是一段 `assistant_initiated` 经历。没有填满每个时刻表槽位，缺的会显示“无记录（可能到点没醒）”，这不等于失职。
- **状态节律 `body/`**：26 行历史 = 9 条 incoming + 10 条 outbound + 7 条 heartbeat；`state.json` 是最后一次心跳后的四变量和计数。这套示例里的自评强度没有触发 `noteEmotion()` 的写入阈值，所以没有 `emotion` 行（正常）。
- **日记 `diary/2026-12-24.txt`**：小满写的一页，照着 [`../templates/diary-sample.txt`](../templates/diary-sample.txt) 的排版（日期星期独占一行、正文首行空两个汉字、全角标点，不用 Markdown 标记）；文末有一条 `【补记｜23:20】`。

## 用 `tools/` 只读预览

在仓库根目录运行（`--config` 放在工具名后、子命令前/后都可以；配置里的路径相对仓库根解析）：

```bash
# 情绪：看固定日期的记录最直观
node tools/emotion.cjs --config examples/preview.config.json --digest 2026-12-23
node tools/emotion.cjs --config examples/preview.config.json --digest 2026-12-24
node tools/emotion.cjs --config examples/preview.config.json --audit --date 2026-12-23

# 状态节律、情绪条、表达关、经历账
node tools/body.cjs --config examples/preview.config.json
node tools/urge.cjs --config examples/preview.config.json history
node tools/gate.cjs --config examples/preview.config.json recent --n 3
node tools/gate.cjs --config examples/preview.config.json stats
node tools/ledger.cjs --config examples/preview.config.json stats
node tools/ledger.cjs --config examples/preview.config.json audit --date 2026-12-23

# 用语本
node tools/language.cjs --config examples/preview.config.json status
node tools/language.cjs --config examples/preview.config.json list --all
node tools/language.cjs --config examples/preview.config.json heard
node tools/language.cjs --config examples/preview.config.json audit

# 心跳审计：示例日期固定，审计以“运行当天”为基准往前看
node tools/heartbeat.cjs --config examples/preview.config.json --audit --days 3
```

这些命令都只读，不会改 `examples/`。**在 2026-12-25 运行 `--days 3`**，会看到 12-23 有 3 条、12-24 有 4 条记录（12-25 当天没有记录）；过些天再跑，窗口就看不到这三天了——`--audit` 只回看运行当天之前 N 天，不是文件坏了。`emotion.cjs --digest <日期>` 和 `ledger.cjs audit --date <日期>` 是按固定日期查的，不受影响。同理，直接看“此刻情绪”“状态节律”“箱位”时，数值会按你运行时的时钟继续衰减 / 推进；上面的日期只是把故事停在 12-24 深夜。

`memory-box/` 和 `thoughts/` 没有专门的 `tools/` 查看脚本；可以直接读 JSONL，或在把示例复制到临时工作区后，用插件注册的 `qq_memory` / `qq_thought` 查（见下一节）。`tools/selfcheck.cjs` 会往 `dataDir/selfcheck/` 写快照，**不要直接拿它跑仓库里的示例**；想试就把 `examples/workspace` 复制到临时目录，再把配置的 `dataDir` 指过去。示例里没有真实 `selfcheck/` 输出。

## 想用插件实际加载这套示例

1. 把 `examples/workspace` **复制到一个临时目录**（不要直接指向 `examples/workspace`；插件会追加写入，示例就不再只读了）。
2. 在 DSH 的 profile 里按 [`../plugin/README.md`](../plugin/README.md) 装好插件层，把 `dsh-onebot` config 的 `workspacePath` 指向那个临时副本；其余真实开关见 [`../templates/README.md`](../templates/README.md) 和 [`../templates/config.example.json`](../templates/config.example.json)。
3. 这些文件的格式就是插件运行时会读的格式：`emotion.js`、`body.js`、`language.js`、`urge.js`、`heartbeat.js`、`memory-box.js`、`thought-book.js` 都能按原路径加载它们。注意 `private:demo-ache` 不是任何真实 QQ 会话；用真实账号聊天时，新消息会按引擎自己的规则接入（例如经历账会新开一段经历，心跳和定时回合才会往心跳账追加）。如果不想混入真实数据，只在隔离的测试 profile 里试，或者试完删掉临时副本。

所有内容都是虚构的；请不要把真实对话或账号替换进这个目录再提交。
