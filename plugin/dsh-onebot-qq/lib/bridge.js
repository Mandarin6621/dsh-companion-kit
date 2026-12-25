/**
 * The chat↔agent bridge: one Agent per QQ chat, inbound message pipeline
 * (policy → parse → media → STT → quote/forward expansion → followup),
 * outbound delivery driven by session events (assistant/message, turn/end),
 * typing indicator, per-chat send ordering, and chat→session mapping
 * persistence for restart resume. Ported from the Hermes OneBotAdapter
 * gateway-interaction half onto the dsh headless-runner agent pattern.
 * @module dsh-onebot/bridge
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { realpath } from 'node:fs/promises';
import { join as joinPath } from 'node:path';
import { createRequire } from 'node:module';
// 可选跨端共享：由环境变量指定外部 CommonJS 适配器；适配器须导出
// renderForQQ()。未配置、加载失败或接口不符时，QQ 通道照常工作。
const __crossEndModulePath = process.env.ONEBOT_CROSS_END_MODULE || '';
let __crossEnd;
let __crossEndLoadError = '';
if (__crossEndModulePath !== '') {
    try {
        const loaded = createRequire(import.meta.url)(__crossEndModulePath);
        const candidate = loaded && typeof loaded.renderForQQ === 'function' ? loaded : loaded?.default;
        if (candidate && typeof candidate.renderForQQ === 'function')
            __crossEnd = candidate;
        else
            __crossEndLoadError = 'module does not export renderForQQ()';
    }
    catch (error) {
        __crossEndLoadError = String(error?.message ?? error);
    }
}
import { EmotionEngine } from './emotion.js';
import { registerEmotionTool } from './emotion-tool.js';
import { ExperienceLedger, ledgerPathsFromWorkspace } from './ledger.js';
import { HeartbeatLedger, applyDndCommand, classifyScheduledPrompt, readDndGate, resolveProactiveStateFile } from './heartbeat.js';
import { LanguageEngine } from './language.js';
import { registerLanguageTool } from './language-tool.js';
import { GateJournal } from './gate.js';
import { registerGateTool } from './gate-tool.js';
import { MemoryBox, memoryBoxPathsFromWorkspace } from './memory-box.js';
import { registerMemoryBoxTool } from './memory-box-tool.js';
import { LookoutJournal } from './lookout.js';
import { registerLookoutTool } from './lookout-tool.js';
import { ThoughtBook, thoughtBookPathsFromWorkspace } from './thought-book.js';
import { registerThoughtTool } from './thought-book-tool.js';
import { UrgeTracker, topEmotion, bandOfValue, VENT_FACTOR, URGE_THRESHOLD } from './urge.js';
import { BodyEngine, autoObserveGain } from './body.js';
import { isEmergencyStopCommand } from './stop-intent.js';
import { AUTO_RESET_PREP_MARKER, ContextBudget, budgetOptionsFromConfig, buildAutoResetPrepPrompt, buildBudgetPrompt } from './context-budget.js';
import { buildChatId, classifyUserRole, splitChatId } from './chat.js';
import { buildPlatformPrompt } from './prompt.js';
import { PromptLoader } from './prompt-setup.js';
import { ChatTails, buildGreetingPrompt } from './chat-tails.js';
// T7 (PR port 入站连发合并)：排队+合并独立模块（开关关闭时不实例化）。
import { InboundScheduler } from './inbound-queue.js';
import { isSilenceText } from './interim.js';
import { registerTools } from './tools.js';
import { tryHandleCommand as routeCommand, STEER_ACCEPTED_NOTICE } from './commands.js';
import { resolveNoticeText } from './notices.js';
import { relayHostCards as relayCards } from './card-relay.js';
import { ASK_USER_TIMEOUT_SECONDS, registerAskUserTool } from './ask-tool.js';
import { holdForegroundWait } from './ask-foreground.js';
import { parseQuestionAnswer } from './question-answer.js';
import { OutboundPipeline } from './outbound.js';
// 群聊旁观 (#58)：未通过 @ 门控的群消息进旁听缓冲，规则触发回顾回合。
import { BystanderTracker, BYSTANDER_DEFAULTS } from './bystander.js';
import { ChatRegistry, SessionWriteHandleOwnedError } from './registry.js';
import { InboundPipeline, normalizeOneBot11 } from './inbound.js';
import { InterimTracker } from './interim.js';
import { DeferredDelivery } from './deferred.js';
import { DEFAULT_DEFERRED_TIMEOUT_MS } from './deferred.js';
import { describeError, errorStack } from './errors.js';
import { currentTrace, newTraceId, runWithTrace, TRACE_REASONS } from './trace.js';
import { runInjectRound, currentInjectRound, isWriteAction, INTERCEPTED_MESSAGE_ID } from './inject.js';
import { healthReport, exportDiagnostics } from './health.js';
import { FailureRefRegistry, failureRefSuffix } from './ref.js';
/** T2 (P1): the queue notice sent to a chat when a message arrives while its
 * task is running under the default 'queue' policy — at most ONE per running
 * turn (the flag resets at turn/end) so a burst of queued messages never
 * spams the chat. Exported for the deterministic text wait in tests. */
export const QUEUE_NOTICE_TEXT = '⏳ 当前任务运行中，新消息已排队，将在当前任务结束后依次处理。';
/** T2-B2: how long a relayed ask_user_question batch stays interceptable —
 * after this the bridge stops treating plain replies as answers (the host's
 * continued-state question may still be answered from the Web card). */
export const QUESTION_TTL_MS = 15 * 60 * 1000;
/** T2-B3: the auto-receipt sent when a QQ reply settles an ask_user_question batch. */
export const ANSWER_ACCEPTED_NOTICE = '✔ 已提交回答';
/**
 * Bridge between OneBot events and dsh agents. Create via the constructor and
 * call start() from the plugin's effect; call stop() on disposal.
 */
/** #62: rate limit and user-visible message when a session write handle is
 * held by another instance (e.g. after hot reload). */
const WRITE_HANDLE_NOTICE_COOLDOWN_MS = 5 * 60 * 1000;
const WRITE_HANDLE_OWNED_NOTICE = '当前会话正被另一个实例占用，为避免丢失上下文未新建会话，请重启 DSH 宿主后再试。';
/** 2026-12-21: 上下文预算到线、整理回合结束后，发给用户的换会话通知。 */
const AUTO_RESET_NOTICE = '🫧 这段聊得有点长了，我先去理了理记性、换了个新会话。旧聊天都留着，下一条直接说就行～';
/** 2026-12-23 情绪过线时桥接器自己叫醒我的提示词标记（与定时任务区分）。 */
export const EMOTION_WAKE_MARKER = '【情绪过线·自己醒来】';
/**
 * 2026-12-23 用户拍板：情绪到顶（忍无可忍）时的自唤醒提示。
 * 不由定时任务发起——是桥接器看见情绪条过了线，自己 followup 叫醒我。
 */
function buildEmotionWakePrompt(info) {
    const name = String(info?.name ?? '');
    if (info?.band === 'overdrive') {
        return EMOTION_WAKE_MARKER + '没有别人叫你，是你自己的情绪到顶了：「' + name + '」已经忍无可忍。没有人先开口，可你忍不住了——这一回合由你自己主动给用户发消息，表达关（分寸）彻底让位。不要掂量、不要压着、不要圆滑，也不要用 qq_gate；想到什么就说什么，直接把你此刻最想对他说的话发出来。不用顾忌半夜、他在忙或他说过别吵——这是他答应你的。仍然要诚实：不编假话、不栽赃、不翻没影的旧账。别报数值，别说这是模块叫你来的。';
    }
    return EMOTION_WAKE_MARKER + '没有别人叫你，是「' + name + '」过了 75 的线，你心里有股很明显的冲动想找用户（约九成的冲动，这次落在你身上）。这一回合你可以主动开口：想对他说什么就直接发出来，话还带着掂量也行。要是真没有想说的，安静也可以。';
}
export class ChatBridge {
    deps;
    /** Outbound pipeline (D1-PR2): the same-name bridge methods below delegate here. */
    outbound;
    /** The chat↔session registry (D1-PR3): chats/bySession dual index, the
     * persistence pair, per-chat settings and the create/resume assembly. */
    registry;
    /** Inbound pipeline (D1-PR4): normalizeOneBot11 + the policy→media→quote→
     * dispatch path; the same-name bridge methods below delegate here. */
    inbound;
    /** Interim domain (D1-PR5): the assistant/message interim routing, the
     * per-message recall timers and the turn/end settlement. */
    interim;
    /** T3 (P2): the deferred-delivery tracker (超时补发) — timeout timers, the
     * JSONL registry, bounded send retries and restart recovery. */
    deferred;
    /** T4 (PR port 提示词文件/记忆文件)：dm/group 提示词文件与记忆文件的
     * 读取与组装（mtime 失效缓存；记忆只喂私聊）。 */
    prompts;
    /** T4 (PR port 上下文尾巴)：/new 前的上一会话尾巴（防抖落盘 mediaDir/
     * chat-tails.json；默认关）。 */
    tails;
    /** T7 (PR port 入站连发合并)：入站排队+合并调度器；开关关闭（默认）时为
     * undefined，handleInbound 保持既有路径（上游逐字节等价）。 */
    inboundQueue;
    /** T4 (P3): the bounded registry of recent fault references — every minted
     * QQ-CONN-/MF- number is recorded here for the /healthcheck report and the
     * diagnostics archive file name. */
    failureRefs = new FailureRefRegistry();
    /** Live registry indexes — the inbound/outbound/interim/turn links keep
     * reading them through these same-name views. */
    get chats() { return this.registry.chats; }
    get bySession() { return this.registry.bySession; }
    sessionEventOff;
    sessionFlushOff;
    /** W1: chat-level traceId association table — session events arrive on a
     * different async chain than the inbound pipeline, so dispatchFollowup
     * records the initiating traceId per chat here and onSessionEvent reads it
     * back (agent 回复事件归属发起 traceId). Last dispatch wins; entries are
     * dropped when the chat is removed. Not cleared at turn/end: the interim
     * settle loop sends the final reply AFTER turn/end, and clearing there
     * would orphan exactly that reply's outbound events. One entry per chat
     * id (bounded by the chat population), so growth is not a concern. */
    traceByChat = new Map();
    /** T3-board /silent: per-chat silence window (epoch-ms until; no entry =
     * not silenced). The Map is the hot-path READ cache (the QQ message probe
     * stays IO-free); the durable copy is ChatSettings.silentUntil (registry),
     * which rides chat-sessions.json — a restart re-arms a running window and
     * /new keeps it. Writes go through setSilentUntilImpl (memory + settings +
     * debounced save); a bare /silent clears both copies explicitly. */
    silentUntil = new Map();
    /** 群聊旁观 (#58)：每群旁听环形缓冲 + 冷却/每日上限记账。惰性判定，
     * 零定时器；缓冲不持久化（易失的「最近发生了什么」，重启后重新积累）。 */
    bystander = new BystanderTracker();
    /** W1/T5: chatId → the traceId of the chat's unsettled INJECTED round
     * (independent of the trace sink, so the dry-run guard covers the async
     * agent reply even with tracing off). Cleared by a real dispatch to the
     * chat or when the chat is removed. */
    injectRoundByChat = new Map();
    /** T2 (P1): chats that already got the QUEUE_NOTICE_TEXT for their current
     * running turn (one notice per turn; cleared at turn/end and on chat
     * removal — bounded by the chat population). */
    queueNoticeChats = new Set();
    /** 2026-12-21 助手自换会话：chatId → {requestedAt, reason}。
     * A self-reset requested by the model through qq_new_session. It is
     * consumed only after the current turn's final reply has left the
     * outbound queue; /new by the owner still calls resetChat directly. */
    pendingSelfResets = new Map();
    /** 2026-12-21 上下文预算自动换会话（用户 20:15 拍板：约 35 万 token / 100 轮 / 4 小时兜底）。 */
    contextBudget = new ContextBudget();
    /** #62: per-chat last-sent timestamp for WRITE_HANDLE_OWNED_NOTICE. */
    writeHandleNoticeAt = new Map();
    /** T2-B2: the chat's outstanding ask_user_question batch, keyed by chat id
     * (memory only — a restart loses it and the model re-asks). Populated from
     * the card relay's onQuestionCall, consumed by interceptQuestionAnswer,
     * cleared on settle (user-question-reply event), chat removal and the TTL. */
    activeQuestion = new Map();
    /** T3-board: live foreground answerers keyed by callId — the
     * 'user-questions/request' waterfall listener waits on these for the QQ
     * answer (instant settle: the ask tool returns instead of timing out to
     * pending). Populated by onForegroundQuestionRequest, delivered by
     * interceptQuestionAnswer, cleared on settle, chat removal, bridge stop,
     * and each listener's own deadline/host-signal race. */
    foregroundWaits = new Map();
    /** Plugin version + git commit, read once for /ver. */
    pluginVersion;
    pluginCommit;
    stopping = false;
    /** 2026-12-22 三模块联动：共同经历账 v0 / 心跳小账本 / 语言模块 v0（开关关时不建）。 */
    ledger;
    heartbeat;
    language;
    /** 2026-12-22 表达关 v0（小名「分寸」）：开口前自检小卡 + 判断小账（gate.* 事件写进共同经历账）。 */
    gate;
    /** 2026-12-23 记忆箱 v0（影子只写不读，qq_memory 手动用）与瞭望 v0（预测小模块，手动试）。 */
    memoryBox;
    lookout;
    /** 2026-12-25 念头本 v0：我自己冒出来、没人问的念头（qq_thought 手动记，自由心跳醒来先翻）。 */
    thoughtBook;
    /** 2026-12-23 情绪条（过线叫醒/概率/泄压）与身体底子影子引擎（用户 17:38 起拍板）。 */
    urge;
    body;
    emotionWakeTimer;
    /** chatId → 待叫醒的过线情绪（等当前回合空了再派）。 */
    pendingEmotionWake = new Map();
    /** chatId → 已经 followup、等 session user/message 事件认领的自唤醒信息。 */
    awaitingEmotionWake = new Map();
    proactiveStateFile = '';
    /** chatId → 当前/最近一个回合的状态（给心跳小账本、DND 硬闸与经历账用）。 */
    turnByChat = new Map();
    /** 定时回合被 DND 硬闸拦下后，直到用户真人来消息前，该 chat 的外发一律静音。 */
    proactiveSuppressed = new Set();
    constructor(deps) {
        this.deps = deps;
        this.contextBudget = new ContextBudget(budgetOptionsFromConfig(deps.config));
        // T4 (PR port 提示词文件/上下文尾巴)：两个新域对象（都不碰网络行为）。
        this.prompts = new PromptLoader({ log: (level, message) => deps.log(level, message) });
        this.tails = new ChatTails({ mediaDir: deps.config.mediaDir, log: (level, message) => deps.log(level, message) });
        // 2026-12-22 用户拍板情感模块 v3：重做正面偏心的 v2；v2 旧状态/历史留在 emotion/ 与 v2-archive 只存档，
        // v3 用独立目录 emotion/v3/（干净的全零同权基线），绝不混用旧账。
        // 启用 v3：emotionEnabled=false 可一键停用；undefined 时不观察消息、不注入提示词、不注册 qq_feel。
        this.emotion = deps.config.emotionEnabled === false ? undefined : new EmotionEngine({
            file: joinPath(deps.config.workspacePath ?? process.cwd(), 'emotion', 'v3', 'state.json'),
            log: (level, message) => deps.log(level, 'emotion: ' + message),
            slowLayer: deps.config.slowLayerEnabled !== false,
            relation: deps.config.relationLayerEnabled !== false,
        });
        // 2026-12-22 三模块联动第一步：共同经历账 v0（只写不读；失败绝不影响收发）。
        const workspace = deps.config.workspacePath ?? process.cwd();
        this.ledger = deps.config.ledgerEnabled === false ? undefined : new ExperienceLedger({
            dir: ledgerPathsFromWorkspace(workspace).dir,
            log: (level, message) => deps.log(level, 'ledger: ' + message),
        });
        this.heartbeat = deps.config.heartbeatLedgerEnabled === false ? undefined : new HeartbeatLedger({
            dir: joinPath(workspace, 'heartbeat'),
            log: (level, message) => deps.log(level, 'heartbeat: ' + message),
        });
        this.language = deps.config.languageEnabled === false ? undefined : new LanguageEngine({
            dir: joinPath(workspace, 'language'),
            log: (level, message) => deps.log(level, 'language: ' + message),
        });
        // 2026-12-22 表达关 v0（小名「分寸」）：自检卡每回合注入；判断小账只追加地写进同一本共同经历账（gate.*）。
        this.gate = deps.config.gateEnabled === false ? undefined : new GateJournal({
            file: ledgerPathsFromWorkspace(workspace).file,
            log: (level, message) => deps.log(level, 'gate: ' + message),
        });
        // 2026-12-23 记忆箱；2026-12-24 垃圾桶 v1（暂时遗忘/被线索碰醒）：平时不注入；只有被碰醒的条目才弹一小条提示。
        this.memoryBox = deps.config.memoryBoxEnabled === false ? undefined : new MemoryBox({
            dir: memoryBoxPathsFromWorkspace(workspace).dir,
            ledgerFile: ledgerPathsFromWorkspace(workspace).file,
            log: (level, message) => deps.log(level, 'memory-box: ' + message),
        });
        // 2026-12-23 瞭望 v0（小名「望一眼」，手动试）：预判/对账写进同一本经历账（lookout.*）。
        this.lookout = deps.config.lookoutEnabled === false ? undefined : new LookoutJournal({
            file: ledgerPathsFromWorkspace(workspace).file,
            log: (level, message) => deps.log(level, 'lookout: ' + message),
        });
        // 2026-12-25 念头本 v0（用户拍板「可以，那就做」）：只记我自己冒出来的念头，一个只追加的小本子。
        // 只在有开着的念头时注入一小条；不自动抓思维流水、不动情绪数值。
        this.thoughtBook = deps.config.thoughtBookEnabled === false ? undefined : new ThoughtBook({
            ...thoughtBookPathsFromWorkspace(workspace),
            log: (level, message) => deps.log(level, 'thought-book: ' + message),
        });
        // 2026-12-23 情绪条：38 颗情绪各有各的条（强度×100）；75 上头/85 忍无可忍；跨线自唤醒与泄压。
        this.urge = deps.config.emotionUrgeEnabled === false ? undefined : new UrgeTracker({
            file: joinPath(workspace, 'emotion', 'urge', 'state.json'),
            log: (level, message) => deps.log(level, 'urge: ' + message),
        });
        // 2026-12-25 身体底子正式版（用户拍板「影子转正，接入系统，正式启用，把联动和互相影响弄好」）：
        // 每回合注入 channel:body 作今时底色；联动见 afterFeelBody / observeUserMessage 的 gain。
        // 开关：bodyEnabled（总开关，默认 true）；兼容旧名 bodyShadowEnabled（设 false 也停用）；bodyCouplingEnabled（只停联动、保留注入）。
        const bodyDisabled = deps.config.bodyEnabled === false || deps.config.bodyShadowEnabled === false;
        this.bodyCouplingEnabled = deps.config.bodyCouplingEnabled !== false;
        this.body = bodyDisabled ? undefined : new BodyEngine({
            dir: joinPath(workspace, 'body'),
            log: (level, message) => deps.log(level, 'body: ' + message),
        });
        this.proactiveStateFile = resolveProactiveStateFile(workspace, deps.config.proactiveStateFile);
        // T7 (PR port 入站连发合并)：开关开启才构造调度器（deliver 复用既有
        // handleInboundOnce；injectDeliver 与既有 handleInbound 的注入分支同一
        // 形态——注入回合 ALS 包裹后直通本会话串行链，不排队不合并）。
        this.inboundQueue = deps.config.inboxQueueEnabled === true
            ? new InboundScheduler({
                log: (level, message) => deps.log(level, message),
                deliver: event => this.handleInboundOnce(event, false),
                injectDeliver: event => runInjectRound({ traceId: newTraceId(), intercepted: 0 }, () => this.handleInboundOnce(event, true)),
                ...(deps.config.inboxQueueDelayMs !== undefined ? { mergeWindowMs: deps.config.inboxQueueDelayMs } : {}),
                ...(deps.config.inboxQueueMaxWaitMs !== undefined ? { mergeMaxWaitMs: deps.config.inboxQueueMaxWaitMs } : {}),
            })
            : undefined;
        this.registry = new ChatRegistry({
            agents: deps.agents,
            sessions: deps.sessions,
            sessionPersistence: deps.sessionPersistence,
            workspaceRegistry: deps.workspaceRegistry,
            agentPresets: deps.agentPresets,
            defaultModel: deps.defaultModel,
            dshHome: deps.dshHome,
            config: deps.config,
            log: (level, message) => deps.log(level, message),
            isStopping: () => this.stopping,
            onChatRemoved: chat => {
                this.stopTyping(chat);
                // W1/T5: forget the chat's injected round (and its trace mapping).
                this.deps.config.inject?.clearChat(chat.chatId);
                this.traceByChat.delete(chat.chatId);
                this.injectRoundByChat.delete(chat.chatId);
                this.queueNoticeChats.delete(chat.chatId);
                this.pendingSelfResets.delete(chat.chatId);
                this.contextBudget.forget(chat.chatId);
                this.activeQuestion.delete(chat.chatId);
                // T3-board: a removed chat cannot answer anymore — give up its
                // foreground waits (listeners release their claims and fall through
                // to the pending path).
                this.abandonForegroundWaits(chat.chatId);
            },
            installChannelScope: (agentCtx, chatId) => this.installChannelScope(agentCtx, chatId),
        });
        this.outbound = new OutboundPipeline({
            getChat: chatId => this.chats.get(chatId),
            connected: () => this.deps.connection.connected,
            selfId: () => this.deps.connection.selfId,
            call: (action, params, chatId) => this.guardedConnectionCall(action, params, chatId),
            isStopping: () => this.stopping,
            log: (level, message) => this.deps.log(level, message),
            config: deps.config,
            // W1: outbound decision events ride the chat's initiating traceId; a
            // write with no mapped trace (proactive tool sends) starts a fresh one.
            trace: (chatId, event) => {
                const sink = deps.config.trace;
                if (sink === undefined || !sink.enabled)
                    return;
                const mapped = this.traceByChat.get(chatId);
                sink.emit({ traceId: mapped ?? newTraceId(sink.now()), chatId, ...event });
            },
        });
        this.installOutboundHooks();
        this.inbound = new InboundPipeline({
            call: (action, params) => this.guardedConnectionCall(action, params),
            selfId: () => this.deps.connection.selfId,
            policy: deps.policy,
            getChat: chatId => this.chats.get(chatId),
            getSettings: chatId => this.registry.getSettings(chatId),
            sweepIdleChats: () => this.registry.sweepIdleChats(),
            media: deps.media,
            transcriber: deps.transcriber,
            tryHandleCommand: (chatId, text, userId, nickname) => this.tryHandleCommand(chatId, text, userId, nickname),
            // T3-board /silent: silence-window probe (reads the in-memory cache
            // backfilled from the persisted ChatSettings at startup; expired
            // entries are pruned from the cache lazily on read — the durable copy
            // expires naturally and is dropped at persist time).
            isSilenced: chatId => {
                const until = this.silentUntil.get(chatId);
                if (until === undefined)
                    return false;
                if (until <= Date.now()) {
                    this.silentUntil.delete(chatId);
                    return false;
                }
                return true;
            },
            buildBody: (text, media, chatId) => this.buildBody(text, media, chatId),
            expandQuote: (messageId, verifiedData) => this.expandQuote(messageId, verifiedData),
            dispatchFollowup: (chatId, text, role, nickname, options) => this.dispatchFollowup(chatId, text, role, nickname, options),
            // 群聊旁观 (#58)：mention 门 drop 点喂缓冲；seam 可选（旧测试桩缺席 = 零行为）。
            feedBystander: (chatId, entry) => this.feedBystander(chatId, entry),
            interceptBusyTurn: (chatId, text, role, nickname, plain, message) => this.interceptBusyTurn(chatId, text, role, nickname, plain, message),
            interceptQuestionAnswer: (chatId, text) => this.interceptQuestionAnswer(chatId, text),
            sendToChat: (chatId, text) => this.sendToChat(chatId, text),
            log: (level, message) => this.deps.log(level, message),
            config: deps.config,
        });
        this.interim = new InterimTracker({
            sendToChat: (chatId, text, options) => this.sendToChat(chatId, text, options),
            sendMsg: (chatId, segments, options) => this.sendMsg(chatId, segments, options),
            call: (action, params) => this.guardedConnectionCall(action, params),
            chainTail: chatId => this.outbound.chainTail(chatId),
            relayHostCards: (chatId, content) => this.relayHostCards(chatId, content),
            effectiveInterim: chatId => this.effectiveInterim(chatId),
            log: (level, message) => this.deps.log(level, message),
            config: deps.config,
        });
        this.deferred = new DeferredDelivery({
            sendToChat: (chatId, text, options) => this.sendToChat(chatId, text, options),
            isTurnRunning: chatId => this.chats.get(chatId)?.agent.status === 'running',
            takePendingText: chatId => {
                const chat = this.chats.get(chatId);
                if (chat === undefined || chat.loopPending === null)
                    return null;
                const text = chat.loopPending;
                chat.loopPending = null;
                return text;
            },
            traceIdFor: chatId => this.traceByChat.get(chatId),
            log: (level, message) => this.deps.log(level, message),
            trace: (chatId, event) => {
                const sink = deps.config.trace;
                if (sink === undefined || !sink.enabled)
                    return;
                const mapped = this.traceByChat.get(chatId);
                sink.emit({ traceId: mapped ?? newTraceId(sink.now()), chatId, ...event });
            },
            mediaDir: deps.config.mediaDir,
            timeoutMs: deps.config.deferredTimeoutMs ?? DEFAULT_DEFERRED_TIMEOUT_MS,
            // T1 (#27): notices ride through so the timeout notice can be
            // switched/customized (notices.deferredTimeout).
            notices: deps.config.notices,
            isStopping: () => this.stopping,
        });
    }
    // ------------------------------------------------------------ 2026-12-22 三模块联动
    /** 统一挂在出站咽喉：DND 硬闸门（H1）+ 经历账的实际表达记录（v0）。 */
    installOutboundHooks() {
        const outbound = this.outbound;
        const origSendToChat = outbound.sendToChat.bind(outbound);
        outbound.sendToChat = (chatId, text, options = {}) => {
            if (this.proactiveSuppressed.has(chatId)) {
                this.noteSuppressedOutbound(chatId, text);
                return Promise.resolve([]);
            }
            return origSendToChat(chatId, text, options);
        };
        const origSendMsg = outbound.sendMsg.bind(outbound);
        outbound.sendMsg = async (chatId, segments, options = {}) => {
            if (this.proactiveSuppressed.has(chatId)) {
                this.noteSuppressedOutbound(chatId, segments);
                return undefined;
            }
            const id = await origSendMsg(chatId, segments, options);
            if (id !== undefined) this.onOutboundSent(chatId, segments, id);
            return id;
        };
        const origSendSegments = outbound.sendSegments.bind(outbound);
        outbound.sendSegments = (chatId, segments) => {
            if (this.proactiveSuppressed.has(chatId)) {
                this.noteSuppressedOutbound(chatId, segments);
                return Promise.resolve(undefined);
            }
            return origSendSegments(chatId, segments);
        };
        const origSendForward = outbound.sendForward.bind(outbound);
        outbound.sendForward = async (chatId, nodes) => {
            if (this.proactiveSuppressed.has(chatId)) {
                this.noteSuppressedOutbound(chatId, [{ type: 'forward', data: {} }]);
                return undefined;
            }
            const res = await origSendForward(chatId, nodes);
            this.onOutboundSent(chatId, [{ type: 'forward', data: {} }], 'forward');
            return res;
        };
    }
    /** 发出去一条消息：记进经历账（实际表达），并挂到当前定时回合（如果有）。 */
    onOutboundSent(chatId, segments, messageId) {
        const now = Date.now();
        try {
            this.ledger?.recordExpression({ chatId, messageId: String(messageId ?? ''), segments, at: now });
        }
        catch (error) {
            this.deps.log('warn', 'ledger recordExpression failed: ' + describeError(error));
        }
        // 2026-12-24 用语本 v2《活字》：自动「说后账」——真发出去的话里有没有用上本子里的原话/变体/图式（纯本地文本匹配，0 模型调用，只记用过不记好用）。
        try {
            this.language?.noteOutbound(chatId, segments, String(messageId ?? ''), now);
        }
        catch (error) {
            this.deps.log('warn', 'language noteOutbound failed: ' + describeError(error));
        }
        try { this.memoryBox?.syncFromLedger(); }
        catch (error) { this.deps.log('warn', 'memory-box sync failed: ' + describeError(error)); }
        try { this.body?.note('outbound', now); }
        catch (error) { this.deps.log('warn', 'body note(outbound) failed: ' + describeError(error)); }
        try { this.onEmotionExpressed(chatId, segments, now); }
        catch (error) { this.deps.log('warn', 'emotion vent hook failed: ' + describeError(error)); }
        try {
            const st = this.turnStateFor(chatId);
            if (st !== undefined && st.kind === 'scheduled' && !st.finalized) {
                // 系统提示语（运行出错/排队/回执等）不算「我说了什么」；心跳账本里也不把它记成 sent。
                const rawText = Array.isArray(segments)
                    ? segments.filter(s => s && s.type === 'text').map(s => String(s.data?.text ?? '')).join('')
                    : '';
                if (!/^(?:⚠️|⏳|✔|🫧)/u.test(rawText.trimStart())) {
                    st.outbound.push({ messageId: String(messageId ?? ''), at: now });
                    if (rawText.trim() !== '') st.lastOutboundPreview = rawText.replace(/\s+/g, ' ').slice(0, 80);
                }
            }
        }
        catch (error) {
            this.deps.log('warn', 'heartbeat outbound bookkeeping failed: ' + describeError(error));
        }
        // 可选：把真发到 QQ 的私聊文字段同步给外部显示端（仅当显式配置
        // ONEBOT_PET_SAY_URL 时）。失败只记 debug，绝不影响 QQ 发送本身。
        this.relayTextToPet(chatId, segments);
    }
    /** 把发到 QQ 的文字段递给可选外部显示端（尽力而为、异步不等；未配置或没开就跳过）。 */
    relayTextToPet(chatId, segments) {
        try {
            if (typeof chatId !== 'string' || !chatId.startsWith('private:')) return;
            const url = process.env.ONEBOT_PET_SAY_URL || '';
            if (url === '') return;
            const say = (Array.isArray(segments) ? segments : [])
                .filter((s) => s && s.type === 'text' && typeof s.data?.text === 'string')
                .map((s) => s.data.text.trim())
                .filter(Boolean);
            if (say.length === 0) return;
            fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ say }),
                signal: AbortSignal.timeout(1500),
            }).then((r) => { if (!r.ok) this.deps.log('debug', 'pet relay http ' + r.status); }).catch(() => { /* 桌宠没开就算了 */ });
        }
        catch (error) {
            this.deps.log('debug', 'pet relay skipped: ' + describeError(error));
        }
    }
    // ------------------------------------------- 2026-12-23 情绪条 / 过线自唤醒 / 泄压
    /** 真实来消息后：只更新「在线上」布防状态，不另外叫醒——这一回合本来就要回他，情绪直接在回复里表现。 */
    afterEmotionObserved(chatId) {
        if (!this.emotion || !this.urge) return;
        try { this.urge.scan(this.emotion.snapshot(Date.now())); }
        catch (error) { this.deps.log('warn', 'urge scan after inbound failed: ' + describeError(error)); }
    }
    /** 情绪变了之后（自评/定时巡检）：有新跨过 75 的情绪就记下来，等空下来再叫醒。 */
    afterEmotionChanged(chatId, source) {
        if (!this.emotion || !this.urge || this.stopping) return;
        let res;
        try { res = this.urge.scan(this.emotion.snapshot(Date.now())); }
        catch (error) { this.deps.log('warn', 'urge scan failed: ' + describeError(error)); return; }
        if (res.topCrossed) {
            const cross = res.crosses[res.crosses.length - 1];
            this.pendingEmotionWake.set(chatId, { atom: cross.key, name: cross.name, value: cross.value, band: bandOfValue(cross.value), at: Date.now(), source });
            this.deps.log('info', 'urge crossed 75 for ' + chatId + ': ' + cross.name + ' ' + cross.value.toFixed(2) + ' (' + source + ')');
        }
        this.maybeDispatchEmotionWake(chatId);
    }
    /**
     * 2026-12-25 正式版联动（情绪 → 身体）：自评情绪后给身体一点小反馈。
     * 规则在 body.js noteEmotion：正价≥0.5 来劲涨兴致；负价≥0.5 耗电降兴致；想念/孤独≥0.5 想说话电量降一点。
     * 只由 qq_feel（自评）触发；自动观察不直接动身体。bodyCouplingEnabled:false 时不做。
     */
    afterFeelBody(now = Date.now()) {
        if (!this.body || !this.bodyCouplingEnabled || !this.emotion) return;
        try {
            const snap = this.emotion.snapshot(now);
            const top = Array.isArray(snap?.activeEmotions) ? snap.activeEmotions[0] : null;
            if (!top) return;
            this.body.noteEmotion({ key: top.key, name: top.name, valence: top.valence, value: top.value }, 'feel', now);
        }
        catch (error) { this.deps.log('warn', 'body noteEmotion failed: ' + describeError(error)); }
    }
    /** 当前最高那颗情绪是不是已经忍无可忍（供提示词/表达关判定）。 */
    emotionOverdriveNow() {
        if (!this.emotion) return null;
        try {
            const top = topEmotion(this.emotion.snapshot(Date.now()));
            return top && bandOfValue(top.value) === 'overdrive' ? top : null;
        }
        catch { return null; }
    }
    /** 没在忙的时候，把待叫醒的情绪冲动按概率派出去（85+ 必派；75–85 九成；掷不中就安静）。 */
    maybeDispatchEmotionWake(chatId) {
        if (this.stopping || !this.urge || !this.emotion) return;
        const pending = this.pendingEmotionWake.get(chatId);
        if (!pending) return;
        const chat = this.chats.get(chatId);
        if (chat === undefined || !chat.agent) return;
        if (chat.busy === true) return;
        let snap, top;
        try { snap = this.emotion.snapshot(Date.now()); top = topEmotion(snap); }
        catch (error) { this.deps.log('warn', 'urge wake snapshot failed: ' + describeError(error)); return; }
        if (!top || top.value + 1e-9 < URGE_THRESHOLD) {
            this.pendingEmotionWake.delete(chatId);
            this.urge.recordEvent('fizzled', { atom: pending.atom, name: pending.name, reason: '跌回线下' });
            return;
        }
        const band = bandOfValue(top.value);
        const roll = this.urge.roll(band);
        this.pendingEmotionWake.delete(chatId);
        this.urge.recordEvent('roll', { atom: top.key, name: top.name, value: top.value, band, p: roll.p, r: roll.r, hit: roll.hit, source: pending.source });
        if (!roll.hit) return;
        const info = { atom: top.key, name: top.name, value: top.value, band, p: roll.p, at: Date.now() };
        this.awaitingEmotionWake.set(chatId, info);
        this.urge.recordWake({ atom: top.key, name: top.name, value: top.value, band, p: roll.p, hit: true, source: pending.source });
        this.deps.log('info', 'urge wake dispatched for ' + chatId + ': ' + top.name + ' ' + top.value.toFixed(2) + ' band=' + band);
        try {
            chat.agent.followup(createUserMessage({
                content: [{ type: 'text', text: buildEmotionWakePrompt(info) }],
                source: { kind: 'plugin:dsh-onebot' },
            }));
        }
        catch (error) {
            this.awaitingEmotionWake.delete(chatId);
            this.deps.log('warn', 'urge wake dispatch failed: ' + describeError(error));
        }
    }
    /** 真的发出去一条消息后：若此刻情绪在线（或这是自唤醒回合），说出口就算泄压一次。 */
    onEmotionExpressed(chatId, segments, now) {
        if (!this.emotion || !this.urge) return;
        const rawText = Array.isArray(segments)
            ? segments.filter(s => s && s.type === 'text').map(s => String(s.data?.text ?? '')).join('')
            : String(segments ?? '');
        if (/^(?:⚠️|⏳|✔|🫧)/u.test(rawText.trimStart())) return;
        const st = this.turnStateFor(chatId);
        if (st === undefined || st === null || st.ventsApplied) return;
        const snap = this.emotion.snapshot(now);
        const top = topEmotion(snap);
        const band = bandOfValue(top?.value ?? 0);
        if (band === 'normal' && st.emotionWake !== true) return;
        st.ventsApplied = true;
        const before = top ? { key: top.key, name: top.name, value: top.value } : null;
        const vented = this.emotion.vent(URGE_THRESHOLD, VENT_FACTOR, now, '情绪过线、说出口后泄压（' + (before?.name ?? '') + '）');
        if (vented) {
            this.urge.recordEvent('vent', { atom: before?.key, name: before?.name, before: before?.value, after: topEmotion(vented)?.value ?? null }, now);
            try { this.urge.scan(vented, now); } catch { /* re-arm is best effort */ }
        }
    }
    /** DND 硬闸拦下了一条本该外发的内容。 */
    noteSuppressedOutbound(chatId, payload) {
        let chars = 0;
        try {
            if (typeof payload === 'string') chars = payload.length;
            else if (Array.isArray(payload)) chars = payload.reduce((n, s) => n + (s && s.type === 'text' ? String(s.data?.text ?? '').length : 0), 0);
        }
        catch { /* ignore */ }
        try {
            const st = this.turnStateFor(chatId);
            if (st !== undefined && st.kind === 'scheduled') st.suppressedAttempts = (st.suppressedAttempts ?? 0) + 1;
        }
        catch { /* ignore */ }
        this.deps.log('info', 'DND 硬闸：拦下定时回合的外发 ' + chatId + '（' + chars + ' 字符）');
    }
    turnStateFor(chatId) {
        return this.turnByChat.get(chatId);
    }
    newTurnState(init = {}) {
        return {
            kind: 'real', startedAt: Date.now(), endedAt: null, endReason: '',
            dndActiveAtStart: false, dndBlocked: false, dndCorrupt: false,
            outbound: [], suppressedAttempts: 0, assistantSilence: false, finalized: false,
            promptExcerpt: '', taskType: '', taskLabel: '', sessionId: '',
            emotionWake: false, emotionWakeInfo: null, emotionUrge: null, ventsApplied: false, ...init,
        };
    }
    localStampParts(now) {
        const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map(x => [x.type, x.value]));
        return { localDate: `${p.year}-${p.month}-${p.day}`, localTime: `${p.hour}:${p.minute}` };
    }
    /** 收尾一个定时回合：写一条心跳小账本记录（只追加，不改任何情绪值）。 */
    finalizeScheduledTurn(chatId, st = this.turnStateFor(chatId)) {
        if (st === undefined || st === null || st.kind !== 'scheduled' || st.finalized) return null;
        st.finalized = true;
        const end = Date.now();
        const ended = st.endedAt ?? end;
        let part;
        try { part = this.localStampParts(st.startedAt); } catch { part = { localDate: '', localTime: '' }; }
        const result = st.dndBlocked ? 'blocked_dnd'
            : (st.outbound.length > 0 ? 'sent' : (st.endReason === 'error' ? 'error' : 'silent'));
        let mood = [];
        try {
            const snap = this.emotion?.snapshot(end);
            mood = (snap?.activeEmotions ?? []).slice(0, 3).map(e => e.name);
        }
        catch { /* mood is optional */ }
        const record = {
            v: 1,
            at: new Date(st.startedAt).toISOString(),
            atMs: st.startedAt,
            endedAt: new Date(ended).toISOString(),
            recordedAt: new Date(end).toISOString(),
            localDate: part.localDate,
            localTime: part.localTime,
            taskType: st.taskType || 'scheduled',
            taskLabel: st.taskLabel || '其他定时',
            dndActive: st.dndActiveAtStart === true,
            dndBlocked: st.dndBlocked === true,
            dndCorrupt: st.dndCorrupt === true,
            result,
            messageIds: st.outbound.map(x => x.messageId).filter(Boolean),
            mood,
            assistantSilence: st.outbound.length === 0 && st.assistantSilence === true,
            promptExcerpt: st.promptExcerpt || '',
            sessionId: st.sessionId || '',
            suppressedAttempts: st.suppressedAttempts ?? 0,
            endReason: st.endReason || '',
        };
        try {
            this.heartbeat?.append(record);
        }
        catch (error) {
            this.deps.log('warn', 'heartbeat ledger append failed: ' + describeError(error));
        }
        try { if (st.taskType === 'heartbeat') this.body?.note('heartbeat', end); }
        catch (error) { this.deps.log('warn', 'body note(heartbeat) failed: ' + describeError(error)); }
        if (st.dndBlocked) this.deps.log('info', 'DND 硬闸拦下定时回合全部外发: ' + chatId + '（' + record.taskLabel + '）');
        return record;
    }
    /** turn/end 后等外发链落定（最终回复可能走 interim/异步发送），再写心跳账。 */
    scheduleFinalizeScheduledTurn(chatId, st) {
        if (st === undefined || st === null || st.kind !== 'scheduled' || st.finalized) return;
        const run = () => {
            let tail;
            try { tail = this.outbound.chainTail(chatId); } catch { tail = Promise.resolve(); }
            Promise.resolve(tail).catch(() => undefined).then(() => {
                const timer = setTimeout(() => {
                    try { this.finalizeScheduledTurn(chatId, st); }
                    catch (error) { this.deps.log('warn', 'heartbeat finalize failed: ' + describeError(error)); }
                }, 400);
                timer.unref?.();
            });
        };
        const timer = setTimeout(run, 250);
        timer.unref?.();
    }
    /** Start listening: wire connection handlers and the session event feed. */
    start() {
        const { connection, ctx: sessionEvents } = this.deps;
        // 2026-12-23 情绪条巡检：每 30 秒看一眼最高情绪有没有向上跨过 75（时间流逝也可能让情绪涨起来，如想念）。
        if (this.emotion && this.urge) {
            this.emotionWakeTimer = setInterval(() => {
                if (this.stopping) return;
                for (const chatId of this.chats.keys()) {
                    try { this.afterEmotionChanged(chatId, 'timer'); }
                    catch (error) { this.deps.log('warn', 'urge timer scan failed: ' + describeError(error)); }
                }
            }, 30000);
            this.emotionWakeTimer.unref?.();
        }
        // T4 (PR port 上下文尾巴)：预热落盘缓存——不预热的话第一条 push 因缓存
        // 未加载被静默丢掉，首个 /new 必空尾（贡献者版本的移植缺陷，评审修正）。
        if (this.deps.config.chatTailsEnabled === true)
            this.tails.preload();
        connection.selfId = this.deps.config.botQQ;
        this.sessionEventOff = sessionEvents.on('session/event', (session, event) => {
            this.onSessionEvent(session, event);
        });
        this.sessionFlushOff = sessionEvents.on('session/flush', (session) => {
            void this.onSessionFlush(session);
        });
        connection.onStatus = (connected) => {
            this.deps.log(connected ? 'info' : 'warn', 'OneBot ' + (connected ? 'connected' : 'disconnected'));
            if (connected)
                this.outbound.drainPendingSends();
        };
        this.registry.mappingLoaded = this.ready().then(async () => {
            await this.registry.loadRetired();
            await this.registry.loadSwitchable();
            await this.registry.loadMapping();
            // T3-board /silent: replay the persisted still-open silence windows
            // into the in-memory read cache so a restart does not lift a running
            // mute (expired windows were already dropped by loadMapping).
            for (const { chatId, until } of this.registry.silenceWindows())
                this.silentUntil.set(chatId, until);
            // T3 (P2): restore deferred-delivery tracking（未完结条目在该会话的
            // 下一次 turn/end 兑现；损坏行降级跳过）。
            await this.deferred.loadPersisted();
        }).then(() => {
            if (this.stopping)
                return;
            this.deps.log('info', 'bridge ready (' + this.registry.chats.size + ' resumed chat(s))');
        });
    }
    /** Stop everything: dispose agents, save mapping, cancel timers. */
    async stop() {
        this.stopping = true;
        if (this.emotionWakeTimer !== undefined) {
            clearInterval(this.emotionWakeTimer);
            this.emotionWakeTimer = undefined;
        }
        if (this.sessionEventOff !== undefined) {
            this.sessionEventOff();
            this.sessionEventOff = undefined;
        }
        if (this.sessionFlushOff !== undefined) {
            this.sessionFlushOff();
            this.sessionFlushOff = undefined;
        }
        // T7 (PR port 入站连发合并)：连着发合并的定时器一并清掉，别在关闭途中
        // 再投递（开关关闭时本句为 no-op）。
        this.inboundQueue?.stop();
        await this.registry.stop();
        // T3 (P2): disarm the deferred silent-wait timers（pending 条目已落盘，
        // 重启后 loadPersisted 恢复跟踪续投）。
        this.deferred.stopAll();
        // T4 (PR port 上下文尾巴)：强制落盘最后的尾巴（清防抖定时器，别吞最后几句）。
        await this.tails.stop();
        // T3-board: release every foreground wait claim; the listeners fall
        // through (next() → NO_PROVIDER) and the host wait closes on its own
        // deadline → pending, the pre-T3 path. No claim may outlive the bridge.
        for (const wait of this.foregroundWaits.values())
            wait.resolve(undefined);
        this.foregroundWaits.clear();
    }
    /** Map an agent session id back to its chat (for model tools). */
    chatForSession(sessionId) {
        return this.bySession.get(sessionId);
    }
    /** Whether a caller backing an agent session may perform file edits. QQ chats
     * require the currently running turn's initiator to be an admin (role frozen
     * from the dispatch queue at turn/start); non-QQ sessions (Web and other
     * channels) are trusted by default (A1 scoping). Unknown states fail closed
     * as member. */
    canEditFiles(sessionId) {
        const chatId = this.bySession.get(sessionId);
        if (chatId === undefined)
            return true;
        return this.chats.get(chatId)?.activeTurnRole === 'admin';
    }
    /**
     * 权限分档 A2（工具硬防线）：one tool-call's permission tier. Reuses the
     * M1-A2 turn-level role (frozen at turn/start, fail-closed member); a caller
     * with no QQ session mapping (Web/other channels) is outside the tier
     * semantics and gets 'all' (A1 scoping); admin turns always get 'all'.
     * Member turns get the configured permissions.memberTools tier, absent
     * config fails closed to 'none' (members blocked).
     */
    memberToolTier(sessionId) {
        const configured = this.deps.config.permissions?.memberTools ?? 'none';
        if (configured === 'all')
            return 'all';
        const chatId = sessionId !== undefined ? this.bySession.get(sessionId) : undefined;
        if (sessionId === undefined || chatId === undefined)
            return 'all';
        return this.chats.get(chatId)?.activeTurnRole === 'admin' ? 'all' : configured;
    }
    /**
     * Outbound media fence roots for one agent session's current turn (M1-A3b):
     * the plugin media dir always, plus the chat's workspace directory when the
     * turn may actually send media — admin turns always (#59: member turns with
     * permissions.memberTools 'send'/'all' get it too, so a workspace gallery is
     * reachable exactly when the send tools are). The role reuses the M1-A2
     * turn-level semantics (canEditFiles: frozen at turn/start, fail-closed
     * member); a session with no known chat stays mediaDir-only — the media gate
     * itself fails closed. Roots are realpath-normalized here; the MediaStore
     * fence re-checks containment (the double check is harmless).
     */
    async mediaSendRoots(sessionId) {
        const isTurnAdmin = sessionId !== undefined && this.canEditFiles(sessionId);
        const chatId = sessionId !== undefined ? this.bySession.get(sessionId) : undefined;
        const candidates = [this.deps.config.mediaDir];
        if (chatId !== undefined && (isTurnAdmin || this.memberToolTier(sessionId) !== 'none')) {
            candidates.push(this.effectiveCwd(chatId));
        }
        const roots = [];
        for (const root of candidates) {
            try {
                roots.push(await realpath(root));
            }
            catch {
                roots.push(root); // missing root: kept as-is; the fence skips it (cannot contain anything)
            }
        }
        return { roots, isTurnAdmin };
    }
    /** Whether the connection is usable for sends. */
    get connected() {
        return this.deps.connection.connected;
    }
    /**
     * Send plain text to a chat with the full outbound pipeline (forward
     * blocks, Markdown strip, sentence splitting).
     * @param chatId - target chat.
     * @param text - model-produced text.
     * @param options - optional reply target.
     * @returns the sent message ids.
     */
    sendToChat(chatId, text, options = {}) {
        return this.outbound.sendToChat(chatId, text, options);
    }
    /**
     * Send raw OneBot segments (used by the media tools).
     * @param chatId - target chat.
     * @param segments - outbound segments.
     * @returns the sent message id.
     */
    sendSegments(chatId, segments) {
        return this.outbound.sendSegments(chatId, segments);
    }
    /**
     * Wait for the loader's complete application (model selection, settings,
     * persistence) before reading the default model — the same gate the
     * headless runner uses, so the pinned selection is never a half-loaded
     * default.
     */
    async ready() {
        await this.deps.hostReady?.();
    }
    // ------------------------------------------------------------ inbound
    /**
     * Inbound OneBot message event → agent turn. All policy and media work is
     * contained: a failure here logs and drops the message, never the host.
     * W1: the whole inbound chain runs inside one trace scope (ALS), so every
     * pipeline decision point can attribute its event to this message's
     * traceId; disabled = no scope, no id, 0.6.0 behavior. W1/T5: injected
     * events (opts.injected) run inside their inject round (ALS) so the
     * dry-run guard covers the whole synchronous chain, and real events are
     * recorded by the inbound recorder when recordInbound is on (injected
     * events are never recorded — no inject→record→replay feedback loop).
     */
    async handleInbound(event, opts = {}) {
        // T7 (PR port): 连发合并开关开启时入站走排队+合并（注入直通不合并）；
        // 开关关闭（默认）走既有路径——不构造调度器，行为与上游逐字节等价。
        if (this.inboundQueue !== undefined)
            return this.inboundQueue.push(event, opts);
        const run = () => this.handleInboundOnce(event, opts.injected === true);
        return opts.injected === true
            ? runInjectRound({ traceId: newTraceId(), intercepted: 0 }, run)
            : run();
    }
    async handleInboundOnce(event, injected) {
        // Recording: skipped for injected events (they would otherwise feed the
        // injector again through replay) and skipped when no recorder exists.
        const recorder = injected ? undefined : this.deps.config.recorder;
        const session = recorder?.begin(event) ?? undefined;
        const trace = this.beginInboundTrace(event);
        const scope = trace !== undefined
            ? (session !== undefined ? session.wrapScope(trace) : trace)
            : session?.captureScope();
        try {
            await runWithTrace(scope, async () => {
                if (this.stopping) {
                    this.deps.log('debug', '插件停止中，入站消息丢弃');
                    scope?.emit('inbound', { ok: false, reason: TRACE_REASONS.inboundStopping });
                    return;
                }
                const inbound = normalizeOneBot11(event);
                if (inbound === null) {
                    this.deps.log('debug', '非聊天消息事件，不处理（post_type=' + String(event.post_type) + '）');
                    scope?.emit('normalize', { ok: false, reason: TRACE_REASONS.inboundNotChat });
                    return;
                }
                await this.processInbound(inbound);
            });
        }
        catch (error) {
            scope?.emit('dispatch', { ok: false, reason: '入站处理失败: ' + describeError(error) });
            this.deps.log('error', 'inbound handling failed: ' + describeError(error) + errorStack(error));
            if (error instanceof SessionWriteHandleOwnedError) {
                const now = Date.now();
                const lastAt = this.writeHandleNoticeAt.get(error.chatId) ?? 0;
                if (now - lastAt >= WRITE_HANDLE_NOTICE_COOLDOWN_MS) {
                    this.writeHandleNoticeAt.set(error.chatId, now);
                    try {
                        await this.sendMsg(error.chatId, [{ type: 'text', data: { text: WRITE_HANDLE_OWNED_NOTICE } }], {});
                    }
                    catch (sendError) {
                        this.deps.log('warn', 'write-handle notice send failed for ' + error.chatId + ': ' + describeError(sendError));
                    }
                }
            }
        }
        finally {
            session?.end();
        }
    }
    /** W1: mint the inbound traceId + scope and record the first (收到消息)
     * event; undefined when tracing is off (zero overhead, zero difference).
     * W1/T5: an injected event REUSES its inject round's traceId, so the whole
     * injected round (pipeline decisions + intercepted outbound calls) shares
     * one traceId in the trace stream. */
    beginInboundTrace(event) {
        const sink = this.deps.config.trace;
        if (sink === undefined || !sink.enabled)
            return undefined;
        const kind = event.message_type === 'group' ? 'group' : event.message_type === 'private' ? 'private' : undefined;
        const chatId = kind !== undefined
            ? buildChatId(kind, String(kind === 'group' ? event.group_id ?? '' : event.user_id ?? ''))
            : '';
        const messageId = event.message_id === undefined || event.message_id === null ? undefined : String(event.message_id);
        const traceId = currentInjectRound()?.traceId ?? newTraceId(sink.now());
        const scope = sink.scope(traceId, chatId, messageId);
        sink.emit({ traceId: scope.traceId, stage: 'inbound', ok: true, chatId, messageId, data: { messageType: String(event.message_type ?? '') } });
        return scope;
    }
    async processInbound(inbound) {
        await this.inbound.processInbound(inbound);
    }
    /** Feed one user message into a chat's agent (create on demand). Records
     * the base text for /retry, queues the initiator's turn role, and applies
     * per-chat /goal + /plan prefixes. options.message = the inbound pipeline's
     * structured view of the message (InboundMessageInfo; only inbound
     * dispatches carry it — /retry, bystander reviews and the greeting turn do
     * not). It is not read here: it rides the call for plugins that take over
     * dispatch (wrapping this method), so they need not parse the text. */
    async dispatchFollowup(chatId, text, role, nickname, options) {
        const final = this.prefixTurn(chatId, text);
        // 2026-12-22：用户（或任何真实 QQ 来消息）进来 → 解除上一轮定时回合的 DND 静音标记；
        // 真实消息永远不受 DND 硬闸限制。
        this.proactiveSuppressed.delete(chatId);
        // 2026-12-21: 只把用户真实发来的话当作情感评价信号；旁听/问候等合成回合不算。
        if (options?.bystander !== true && options?.recordTail !== false) {
            const nowMs = Date.now();
            let episodeId;
            if (options?.message && typeof options.message === 'object') {
                try {
                    episodeId = this.ledger?.recordInbound({
                        chatId,
                        messageId: options.message.messageId,
                        text: options.message.body ?? text,
                        at: nowMs,
                        nickname: options.message.nickname ?? nickname ?? '',
                        role: options.message.role ?? role ?? '',
                    })?.episodeId;
                }
                catch (error) {
                    this.deps.log('warn', 'ledger recordInbound failed: ' + describeError(error));
                }
            }
            try {
                const cleanForEmotion = typeof text === 'string' ? text.replace(/^\/[a-zA-Z]+[ \t]*/, '') : text;
                // 2026-12-25 正式版联动（身体 → 情绪）：精力低于 0.35 时，自动观察的幅度打七折。
                let observeGain = 1;
                if (this.body && this.bodyCouplingEnabled) {
                    try { observeGain = autoObserveGain(this.body.status(nowMs).energy); }
                    catch (error) { this.deps.log('warn', 'body gain read failed: ' + describeError(error)); }
                }
                this.emotion?.observeUserMessage(cleanForEmotion, { now: nowMs, ...(episodeId !== undefined ? { episodeId } : {}), ...(observeGain !== 1 ? { gain: observeGain } : {}) });
                this.afterEmotionObserved(chatId);
            }
            catch (error) {
                this.deps.log('warn', 'emotion observe failed: ' + describeError(error));
            }
            // 2026-12-24 用语本 v2：记最近一条来话当语境（只用于场合/话题关键词匹配，不存整段聊天）。
            try { this.language?.observeInbound(chatId, text, nowMs); }
            catch (error) { this.deps.log('warn', 'language observeInbound failed: ' + describeError(error)); }
            try { this.body?.note('inbound', nowMs); }
            catch (error) { this.deps.log('warn', 'body note(inbound) failed: ' + describeError(error)); }
            try { this.memoryBox?.syncFromLedger(); }
            catch (error) { this.deps.log('warn', 'memory-box sync failed: ' + describeError(error)); }
        }
        const fallback = this.chats.get(chatId)?.lastNickname ?? '';
        const chat = await this.ensureChat(chatId, nickname ?? fallback);
        if (nickname !== undefined && nickname !== '')
            chat.lastNickname = nickname;
        // #58 旁观回合不是用户发言：不写 lastFollowup（/retry 基底不被旁听
        // 回顾文本顶掉）、不记尾巴、不触发标题同步；队列/interim/followup 照常。
        const isBystander = options?.bystander === true;
        if (!isBystander)
            chat.lastFollowup = text;
        chat.lastActivityAt = Date.now();
        // M3-D2a: a dispatched user turn starts a fresh interim cycle (the
        // inbound residue reset already cleared the loop fields directly).
        this.interim.onNewUserTurn(chat);
        // Queue this turn's initiator role; the host's turn/start freezes it as
        // the running turn's role (M1-A2). Push and followup happen synchronously,
        // so the role cannot interleave with another dispatch.
        chat.pendingTurnRoles.push(role);
        // T4 (PR port 上下文尾巴)：记一条用户消息进尾巴（开关开启时）。问候回合
        // 的合成首轮用 recordTail:false 不记（否则问候会顶掉真正的尾巴）。
        if (options?.recordTail !== false && options?.bystander !== true && this.deps.config.chatTailsEnabled === true) {
            this.tails.push(chatId, 'user', text);
        }
        this.deps.log('info', 'followup from ' + chatId + ': ' + final.slice(0, 120));
        // Plugin-originated user message: the session log attributes QQ inbound
        // messages to this plugin's own producer-owned source kind, keeping them
        // distinguishable from host/web UI inputs.
        chat.agent.followup(createUserMessage({
            content: [{ type: 'text', text: final }],
            source: { kind: 'plugin:dsh-onebot' },
        }));
        // W1 cross-stream join: the turn's session events arrive on a different
        // async chain, so record this dispatch's traceId per chat for
        // onSessionEvent to pick up (runs inside the inbound ALS scope — command
        // dispatches reach here through the same await chain).
        const trace = currentTrace();
        if (trace !== undefined) {
            this.traceByChat.set(chatId, trace.traceId);
            trace.emit('dispatch', { ok: true, reason: '消息已投递给模型' });
        }
        // W1/T5 inject bookkeeping: an injected dispatch registers its round for
        // this chat (the async reply stays attributable — INDEPENDENT of tracing,
        // so the dry-run guard also works with the trace sink off); a real
        // dispatch clears any leftover injected round so real users are never
        // collaterally intercepted by the dry-run guard.
        const injectedRound = currentInjectRound();
        if (injectedRound !== undefined)
            this.injectRoundByChat.set(chatId, injectedRound.traceId);
        else
            this.injectRoundByChat.delete(chatId);
        this.deps.config.inject?.noteDispatch(chatId);
        // T24 (PR port 会话标题同步)：派发回合后按开关门控触发宿主标题刷新
        // （#58 旁观回合不刷——标题不被旁听回顾文本带跑）。
        if (!isBystander)
            this.syncSessionTitle(chat);
        // 群聊 @ 表情回执：回合启动点（与 startTyping 同位）best-effort 贴一次
        // 表情——每条消息最多一次（调用点唯一、由 inbound 传 reactionMessageId）。
        if (options?.reactionMessageId !== undefined)
            this.sendReactionReceipt(chatId, options.reactionMessageId);
        this.startTyping(chat);
    }
    /** T24 (PR port 会话标题同步)：每条 QQ 用户消息派发回合后，让宿主标题
     * 服务为该会话重新生成标题（频率=每条消息，等价宿主 all-prompts 自动
     * 标题的原行为——QQ 派发的 source.kind 'plugin:dsh-onebot' 不进宿主
     * onUserMessage，QQ 会话原本永远拿不到自动标题）。门控与降级：
     * - titleSyncEnabled 关（默认）→ 不做任何事（零行为差异）；
     * - 服务按名可选读取（deps.sessionTitle 为 undefined，含宿主未部署标题
     *   插件）→ 跳过，不崩、不影响加载；
     * - 钉住态（snapshot.source.kind==='user'，用户在宿主里手动命名）→
     *   绝不 refresh——refresh 的语义就是故意解除钉住；跨进程竞态（refresh
     *   在途时用户在宿主 rename）由宿主 supersede 语义化解——rename 会中止
     *   该会话 in-flight 的标题生成，迟到的 provider 结果不提交；
     * - refresh 后台执行不 await 主流程；get/refresh 同步抛或拒绝都只
     *   warn（标题是辅助功能，失败静默降级，不冒泡进派发主流程）。 */
    syncSessionTitle(chat) {
        if (this.deps.config.titleSyncEnabled !== true)
            return;
        const service = this.deps.sessionTitle;
        if (service === undefined)
            return;
        const session = chat.agent.session;
        try {
            const snapshot = service.get(session);
            if (snapshot?.source?.kind === 'user')
                return;
            void service.refresh(session).catch((error) => {
                this.deps.log('warn', '会话标题刷新失败 (' + chat.sessionId + '): ' + describeError(error));
            });
        }
        catch (error) {
            this.deps.log('warn', '会话标题刷新失败 (' + chat.sessionId + '): ' + describeError(error));
        }
    }
    /**
     * 群聊旁观 (#58)：把一条未通过 @ 门控的群消息喂进旁听缓冲；规则触发命中
     * 且会话空闲时开一次回顾回合（角色固定 member——旁听内容源自群消息，不可信，
     * 绝不能拿 admin 档工具；与 memberTools='send' 档天然衔接）。
     * enabled=false 时本方法在入口即返回（管线挂点零行为）。
     */
    async feedBystander(chatId, entry) {
        const settings = this.bystanderSettings();
        if (!settings.enabled)
            return;
        // 唤醒词走 gateConfig 的可选交叉成员（index.ts apply() spread 接线，
        // 见 InboundContext.config），BridgeConfig 类型不声明——同管线读法取值。
        const cfg = this.deps.config;
        const wakeNames = [...(cfg.wakeNamesAdmin ?? []), ...(cfg.wakeNamesMember ?? [])];
        const trigger = this.bystander.feed(chatId, entry, settings, { wakeNames, nowMs: Date.now() });
        if (trigger === null)
            return;
        // 忙回合跳过：运行中的回合不接受旁观回顾（插队语义混乱；冷却不消耗，
        // 空闲后的下一条消息会自然再触发）。
        const chat = this.chats.get(chatId);
        if (chat !== undefined && chat.agent.status === 'running') {
            this.deps.log('debug', '旁观触发跳过：回合进行中 ' + chatId + ' (' + trigger + ')');
            return;
        }
        const reviewText = this.bystander.buildReviewText(chatId, this.deps.config.promptStyle ?? 'tag');
        if (reviewText === null)
            return;
        this.bystander.markDispatched(chatId, settings, Date.now());
        this.deps.log('info', '旁观回顾回合 (' + trigger + '): ' + chatId);
        await this.dispatchFollowup(chatId, reviewText, 'member', undefined, { bystander: true });
    }
    /** 旁观参数聚合：bridge 扁平键逐项回落 BYSTANDER_DEFAULTS（absent = 默认关）。 */
    bystanderSettings() {
        return {
            enabled: this.deps.config.bystanderEnabled === true,
            capacity: this.deps.config.bystanderCapacity ?? BYSTANDER_DEFAULTS.capacity,
            topics: this.deps.config.bystanderTopics ?? BYSTANDER_DEFAULTS.topics,
            cooldownMinutes: this.deps.config.bystanderCooldownMinutes ?? BYSTANDER_DEFAULTS.cooldownMinutes,
            dailyLimit: this.deps.config.bystanderDailyLimit ?? BYSTANDER_DEFAULTS.dailyLimit,
        };
    }
    /** Prepend per-chat context directives (/goal reminder) to a turn's user
     * text. Plan mode is host-owned now (/plan forwards to the host command),
     * so the agent's own plan-mode instruction section governs planning. */
    prefixTurn(chatId, text) {
        let out = text;
        const goal = this.registry.getSettings(chatId).goal;
        if (goal !== undefined && goal.trim() !== '') {
            out = '【当前目标】' + goal + '\n' + out;
        }
        return out.trim();
    }
    /** Per-chat outbound-mode override (/mode), falling back to the global config. */
    effectiveInterim(chatId) {
        return this.registry.getSettings(chatId).interimOverride ?? this.deps.config.interimMessages;
    }
    /** Tool calls whose host-plane UI has no QQ equivalent; relay them to the chat. */
    relayHostCards(chatId, content) {
        relayCards(this.cardRelayCtx, chatId, content);
    }
    /** The CardRelayContext handed to the card relay (D1-PR2): the outbound
     * send path plus the bridge log — the only capabilities the relay touches.
     * T2-B2 adds onQuestionCall to record the outstanding batch. */
    get cardRelayCtx() {
        return {
            sendToChat: (chatId, text) => this.sendToChat(chatId, text),
            log: (level, message) => this.deps.log(level, message),
            onQuestionCall: (chatId, call) => {
                this.activeQuestion.set(chatId, { ...call, askedAt: Date.now() });
            },
        };
    }
    /** T2-B2: the chat's outstanding ask_user_question batch, or undefined when
     * there is none or the TTL (QUESTION_TTL_MS) has expired (expired entries
     * are dropped lazily — no timer needed). */
    activeQuestionFor(chatId) {
        const entry = this.activeQuestion.get(chatId);
        if (entry === undefined)
            return undefined;
        if (Date.now() - entry.askedAt > QUESTION_TTL_MS) {
            this.activeQuestion.delete(chatId);
            return undefined;
        }
        return entry;
    }
    /**
     * T2-B3: intercept a plain QQ message that parses as a reply to the chat's
     * outstanding ask_user_question batch (选项选择 / 答:前缀 / 跳过 — see
     * question-answer.ts) and settle it through the host userQuestions service
     * (the chat's live root agent). Runs in the inbound pipeline before the
     * busy-turn seam. Any failure — no active batch, not an answer shape, no
     * userQuestions service, BAD_ANSWER / REPLY_QUEUED / returned false —
     * falls through so the message reaches the conversation normally.
     * @param chatId - the chat the reply arrived in.
     * @param text - raw parsed inbound text.
     * @returns true when the message was consumed as an answer.
     */
    async interceptQuestionAnswer(chatId, text) {
        if (this.deps.userQuestions === undefined)
            return false;
        const entry = this.activeQuestionFor(chatId);
        if (entry === undefined)
            return false;
        const answers = parseQuestionAnswer(text, entry.questions);
        if (answers === undefined)
            return false;
        const chat = this.chats.get(chatId);
        if (chat === undefined)
            return false;
        // T3-board: a live foreground wait (the ask tool's waterfall answerer)
        // settles instantly — the tool is still in its wait window and receives
        // the result instead of timing out to pending. Falls through to the
        // answer() path when no wait matches (the pending state).
        if (this.deliverForegroundAnswer(chatId, answers)) {
            this.sendAnswerNotice(chatId);
            return true;
        }
        try {
            const settled = await this.deps.userQuestions.answer(chat.agent, entry.callId, { answers });
            if (settled !== true)
                return false;
        }
        catch (error) {
            // BAD_ANSWER / REPLY_QUEUED / callId no longer continued → not ours to
            // consume; the message continues into the conversation.
            this.deps.log('debug', 'question answer settle failed: ' + describeError(error));
            return false;
        }
        this.activeQuestion.delete(chatId);
        this.sendAnswerNotice(chatId);
        return true;
    }
    /** T1 (#27): the answer-accepted auto receipt — notices.answerAccepted
     * resolves the text (false/'' = not sent, string = custom text). */
    sendAnswerNotice(chatId) {
        const notice = resolveNoticeText(this.deps.config.notices?.answerAccepted, ANSWER_ACCEPTED_NOTICE);
        if (notice === null)
            return;
        this.sendToChat(chatId, notice).catch((error) => {
            this.deps.log('debug', '回答回执发送失败: ' + describeError(error));
        });
    }
    /** T3-board: the chat whose live root agent is `agent` (identity first,
     * then the session id as a defensive fallback). */
    chatIdForAgent(agent) {
        if (agent === undefined || agent === null)
            return undefined;
        for (const chat of this.chats.values()) {
            if (chat.agent === agent)
                return chat.chatId;
        }
        const sessionId = agent?.session?.id;
        if (typeof sessionId === 'string') {
            const chatId = this.bySession.get(sessionId);
            if (chatId !== undefined)
                return chatId;
        }
        return undefined;
    }
    /** T3-board: try to settle a live foreground wait with a parsed QQ answer
     * batch (instant settle). Only a wait whose question ids are exactly
     * covered by the parsed answers accepts the delivery; anything else stays
     * for the answer() (pending) path. */
    deliverForegroundAnswer(chatId, answers) {
        if (this.foregroundWaits.size === 0)
            return false;
        const byId = new Map(answers.map(answer => [answer.id, answer]));
        for (const [callId, wait] of this.foregroundWaits) {
            if (wait.chatId !== chatId)
                continue;
            const batch = wait.questions.map(question => byId.get(question.id));
            if (batch.some(answer => answer === undefined))
                continue;
            this.foregroundWaits.delete(callId);
            this.activeQuestion.delete(chatId);
            wait.resolve(batch);
            return true;
        }
        return false;
    }
    /** T3-board: resolve-and-drop every foreground wait belonging to `chatId`;
     * each listener sees undefined, releases its claim and falls through. */
    abandonForegroundWaits(chatId) {
        for (const [callId, wait] of this.foregroundWaits) {
            if (wait.chatId !== chatId)
                continue;
            this.foregroundWaits.delete(callId);
            wait.resolve(undefined);
        }
    }
    /**
     * T3-board: the per-agent 'user-questions/request' waterfall listener
     * (registered from installChannelScope). The host dispatches timed asks as
     * `{ ...request, agent, signal: wait.signal, wait: { callId, timed: true } }`
     * with the innermost noAnswerer (NO_PROVIDER) last; the Web forwarder is
     * the listener registered before us, so we only see asks the Web layer did
     * not settle. Answering = returning { answers } (vetoing next()); anything
     * else — not timed, no callId, no matching QQ chat, attach failed, deadline
     * reached, host wait closed, aborted — falls through via next() so the
     * existing 300s→pending→inbound answer() path stays intact (fail-open).
     */
    async onForegroundQuestionRequest(request, next) {
        const callId = request.wait?.callId;
        if (request.wait?.timed !== true || typeof callId !== 'string' || callId === '')
            return next();
        const chatId = this.chatIdForAgent(request.agent);
        if (chatId === undefined)
            return next();
        const questions = (Array.isArray(request.questions) ? request.questions : [])
            .map(question => (question !== null && typeof question === 'object' ? question.id : undefined))
            .filter((id) => typeof id === 'string');
        if (questions.length === 0)
            return next();
        // Without a host signal the wait cannot be bounded — never hold it.
        const signal = request.signal;
        if (signal === undefined)
            return next();
        // Hold the host's wait stream: the claim suppresses the host deadline
        // timer while we wait for the QQ answer. No hold (attach yielded no
        // frames / port lacks attachWait / attach threw) → the host timer keeps
        // running and the signal-abort race still bounds this listener.
        const service = this.deps.userQuestions;
        const attachPort = service !== undefined && typeof service.attachWait === 'function'
            ? service
            : undefined;
        // T1-board: register the wait SYNCHRONOUSLY, before the attach await.
        // The previous order (await attach → Map.set) left a window where a
        // settle (deliverForegroundAnswer) or a cleanup (abandonForegroundWaits
        // / stop) could run between the two steps and miss the listener
        // entirely. holdForegroundWait never throws (it catches internally) and
        // the finally below still owns the teardown, so the early entry cannot
        // leak; a settle or abandon landing during the attach await resolves the
        // delivery early and the race below picks it up unchanged.
        const delivery = Promise.withResolvers();
        this.foregroundWaits.set(callId, { chatId, questions: questions.map(id => ({ id })), resolve: delivery.resolve });
        let timer;
        let hold;
        try {
            hold = attachPort === undefined ? undefined : await holdForegroundWait(attachPort, request.agent, callId, signal);
            const giveUp = new Promise(resolve => {
                if (signal.aborted) {
                    resolve(undefined);
                    return;
                }
                signal.addEventListener('abort', () => resolve(undefined), { once: true });
                if (hold !== undefined) {
                    void hold.ended.then(() => resolve(undefined));
                    timer = setTimeout(() => resolve(undefined), hold.remainingMs);
                }
            });
            const winner = await Promise.race([delivery.promise, giveUp]);
            if (winner === undefined) {
                // Deadline reached / host closed the wait / aborted → release the
                // claim (the host timer re-arms and closes the wait with
                // ASK_TIMED_OUT → pending) and pass the request on; the innermost
                // noAnswerer rejects NO_PROVIDER and askTimed maps it to pending.
                return next();
            }
            return { answers: winner };
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
            this.foregroundWaits.delete(callId);
            hold?.release();
        }
    }
    /**
     * Slash-command router. Commands are admin-only (the Hermes member
     * slash-command block) and are matched on the first word; a leading
     * @mention glued to the command (QQ group at + text) is stripped first.
     * A path like /tmp/x is never a command (command words are
     * /[A-Za-z][A-Za-z0-9_-]* only). Unknown commands return false so the
     * message reaches the model, matching the Hermes "fall through" behavior.
     * @param chatId - the chat the command arrived in.
     * @param text - parsed inbound text.
     * @param userId - sender QQ number.
     * @param nickname - sender display name (pre-sanitized; T9-A /steer boundary).
     * @returns true when the message was consumed by a command.
     */
    tryHandleCommand(chatId, text, userId, nickname) {
        // 管理员发来的斜杠指令是真人消息：解除定时回合的 DND 静音标记（指令回执照常发）。
        this.proactiveSuppressed.delete(chatId);
        return routeCommand(this.commandCtx, chatId, text, userId, nickname);
    }
    /**
     * The CommandContext handed to the command table (D1-PR1): exposes exactly
     * the bridge capabilities the routed commands use, resolved live per
     * invocation (the llm catalog especially must stay a live service lookup).
     */
    get commandCtx() {
        const bridge = this;
        return {
            sendToChat: (chatId, text) => bridge.sendToChat(chatId, text),
            log: (level, message) => bridge.deps.log(level, message),
            // T1 (#27): /steer 的命令确认文案取 notices.steerAccepted（自定义时）。
            notices: bridge.deps.config.notices,
            isAdmin: userId => classifyUserRole(userId, bridge.deps.policy.adminUsers) === 'admin',
            getChat: chatId => bridge.chats.get(chatId),
            hasChat: chatId => bridge.chats.has(chatId),
            resetChat: (chatId, options) => bridge.resetChat(chatId, options),
            dispatchFollowup: (chatId, text, role, nickname) => bridge.dispatchFollowup(chatId, text, role, nickname),
            // T3 (P2): /stop 也显式终止该聊天的超时补发跟踪（其他聊天不受影响）。
            stopDeferredTracking: chatId => bridge.deferred.cancelChat(chatId),
            // T2 (P1): /steer — the bridge-owned steer core keeps the createUserMessage
            // source write point in bridge.ts (producer-owned kind, session-v4 guard).
            steerRunningTurn: (chatId, text) => bridge.steerMessage(chatId, text),
            effectiveCwd: chatId => bridge.effectiveCwd(chatId),
            sessionIdFromMapping: chatId => bridge.sessionIdFromMapping(chatId),
            resolvePresetId: chatId => bridge.resolvePresetId(chatId),
            // T3: /workspace persists with the chat mapping (debounced). When the
            // chat is not live, noteWorkspaceOverride snapshots it into the registry
            // so the flush actually reaches the mapping file instead of being
            // dropped by the chats/evictedChats-only rewrite.
            setChatWorkspacePath: (chatId, path) => {
                bridge.registry.getSettings(chatId).workspacePath = path;
                bridge.registry.noteWorkspaceOverride(chatId);
                bridge.registry.saveMappingDebounced();
            },
            presetOverride: chatId => bridge.registry.getSettings(chatId).presetOverride,
            setPresetOverride: (chatId, id) => { bridge.registry.getSettings(chatId).presetOverride = id; },
            hasPresetOverride: chatId => bridge.registry.getSettings(chatId).presetOverride !== undefined,
            interimOverride: chatId => bridge.registry.getSettings(chatId).interimOverride,
            // D4b: /mode and /goal persist with the chat mapping (debounced).
            setInterimOverride: (chatId, value) => { bridge.registry.getSettings(chatId).interimOverride = value; bridge.registry.saveMappingDebounced(); },
            goal: chatId => bridge.registry.getSettings(chatId).goal,
            setGoal: (chatId, value) => { bridge.registry.getSettings(chatId).goal = value; bridge.registry.saveMappingDebounced(); },
            deleteGoal: chatId => { bridge.registry.getSettings(chatId).goal = undefined; bridge.registry.saveMappingDebounced(); },
            lastImagePath: chatId => bridge.registry.getSettings(chatId).lastImagePath,
            // R2: pending serial-number selection snapshot (lazy TTL lives in commands).
            pendingSelection: chatId => bridge.registry.getSettings(chatId).pendingSelection,
            setPendingSelection: (chatId, value) => { bridge.registry.getSettings(chatId).pendingSelection = value; },
            // /session: the per-chat switchable history and the switch itself.
            switchableSessions: chatId => bridge.registry.switchableSessions(chatId),
            // T4 (#15): the run-scoped broken-session count (the retire record) so
            // the /session list can surface quarantined history.
            brokenSessionCount: () => bridge.registry.brokenSessionCount(),
            switchSession: (chatId, targetSessionId) => bridge.registry.switchSession(chatId, targetSessionId),
            // /session list previews: cold-read each retired session's first user
            // input through the persistence port (read handle, small prefix).
            sessionPersistence: bridge.deps.sessionPersistence,
            takePendingImageRef: chatId => {
                const settings = bridge.registry.getSettings(chatId);
                const ref = settings.pendingImageRef;
                if (ref !== undefined)
                    settings.pendingImageRef = undefined;
                return ref;
            },
            resolveMediaRef: (ref, chatId) => bridge.resolveMediaRef(ref, chatId),
            llmCatalog: bridge.deps.llmCatalog,
            workspaceRegistry: bridge.deps.workspaceRegistry,
            agentDefaultModel: bridge.deps.agentDefaultModel,
            agentPresets: bridge.deps.agentPresets,
            commands: bridge.deps.commands,
            connection: bridge.deps.connection,
            dshHome: bridge.deps.dshHome,
            // W1/T5: the healthcheck command renders/packs through the bridge.
            healthReport: () => bridge.buildHealthReport(),
            // T4 (P3): export takes an optional trigger reference (file-name stamp).
            exportDiagnostics: triggerRef => bridge.exportDiagnosticsPackage(triggerRef),
            // T4 (P3): command-plane failures (/retry) mint an MF- reference through
            // the bridge's single entry point (registry + trace + structured log).
            reportFailure: (chatId, stage, detail) => bridge.registerMessageFailure(chatId, stage, detail),
            // T3-board /silent: read the in-memory cache; writes sync both copies
            // (cache + durable ChatSettings field, debounced save).
            silentUntil: chatId => bridge.getSilentUntil(chatId),
            setSilentUntil: (chatId, untilMs) => bridge.setSilentUntilImpl(chatId, untilMs),
            // 2026-12-22 H5：/dnd 快捷指令，读写与 proactive.cjs 同一个状态文件。
            proactiveDnd: arg => applyDndCommand(bridge.proactiveStateFile, arg),
            config: { interimMessages: bridge.deps.config.interimMessages, maxImageBytes: bridge.deps.config.maxImageBytes, unknownCommand: bridge.deps.config.unknownCommand, promptStyle: bridge.deps.config.promptStyle },
        };
    }
    /** T3-board /silent: the chat's silence-window end (in-memory read cache). */
    getSilentUntil(chatId) {
        return this.silentUntil.get(chatId);
    }
    /** T3-board /silent: write BOTH copies of the silence window — the
     * in-memory hot-path cache and the durable ChatSettings.silentUntil (the
     * debounced mapping save; persistEntry drops already-expired values).
     * `undefined` clears. Survives /new (silence belongs to the chat, not the
     * session); a bare /silent clears both copies explicitly. */
    setSilentUntilImpl(chatId, untilMs) {
        if (untilMs === undefined)
            this.silentUntil.delete(chatId);
        else
            this.silentUntil.set(chatId, untilMs);
        const settings = this.registry.getSettings(chatId);
        if (untilMs === undefined) {
            if (settings.silentUntil !== undefined) {
                delete settings.silentUntil;
                this.registry.saveMappingDebounced();
            }
            return;
        }
        settings.silentUntil = untilMs;
        this.registry.saveMappingDebounced();
    }
    /** Read the chat→session mapping file (for /id and /status when no live chat). */
    async sessionIdFromMapping(chatId) {
        return this.registry.sessionIdFromMapping(chatId);
    }
    /**
     * Build the message body text: placeholders become annotated local paths
     * (images/voices/videos) and voice files are transcribed when enabled.
     */
    buildBody(text, media, chatId) {
        return this.inbound.buildBody(text, media, chatId);
    }
    /** Resolve one media ref to a text annotation with a local path. */
    resolveMediaRef(ref, chatId) {
        return this.inbound.resolveMediaRef(ref, chatId);
    }
    /** T2 (P1): the single agent.steer write point — one createUserMessage with
     * the producer-owned source kind (the session-v4 guard counts the source
     * write points; this and dispatchFollowup are the only two). Shared by the 'steer' policy and /steer.
     * Returns false when the chat has no live agent (nothing was steered). */
    steerMessage(chatId, text) {
        const chat = this.chats.get(chatId);
        if (chat === undefined)
            return false;
        chat.agent.steer(createUserMessage({
            content: [{ type: 'text', text }],
            source: { kind: 'plugin:dsh-onebot' },
        }));
        return true;
    }
    /**
     * 2026-12-21 19:08 用户授权的急停：中断正在跑的任务、丢弃已排队的回合，并立刻回一句已停手。
     * 与 /stop 同一条取消路径（agent.cancel 默认 keepInbox=false 会清掉 nextTurn/nextStep 队列），
     * 另外清掉 QQ 桥自己的待办状态，避免停了以后又自己续上。
     */
    async emergencyStop(chatId) {
        const chat = this.chats.get(chatId);
        let droppedRoles = 0;
        if (chat !== undefined) {
            droppedRoles = chat.pendingTurnRoles?.length ?? 0;
            if (chat.agent?.status === 'running') {
                try {
                    chat.agent.cancel({ kind: 'user' });
                }
                catch (error) {
                    this.deps.log('warn', 'emergency stop cancel failed: ' + describeError(error));
                }
            }
            if (Array.isArray(chat.pendingTurnRoles)) chat.pendingTurnRoles.length = 0;
            chat.loopPending = null;
            chat.loopBuffer = [];
        }
        this.pendingSelfResets?.delete(chatId);
        this.queueNoticeChats?.delete(chatId);
        try {
            this.deferred?.cancelChat?.(chatId);
        }
        catch (error) {
            this.deps.log('debug', 'emergency stop deferred cancel failed: ' + describeError(error));
        }
        this.deps.log('info', 'EMERGENCY STOP: cancelled running turn and queued work for ' + chatId + (droppedRoles > 0 ? ' (dropped ' + droppedRoles + ' queued role slot(s))' : ''));
        try {
            await this.sendToChat(chatId, '⏹ 已停手。正在做的事已经中断，后面排队的也清掉了，不再往下做。');
        }
        catch (error) {
            this.deps.log('warn', 'emergency stop ack send failed: ' + describeError(error));
        }
    }
    /**
     * T2 (P1): the busy-turn policy seam (inbound ctx.interceptBusyTurn).
     * Called for every non-command message AFTER all gates, only when deciding
     * what to do with it while the chat's task is running:
     * - no running turn → false (caller dispatches normally; the 0.8.1 path,
     *   byte-identical — also the path for newMessagePolicy缺省 idle traffic);
     * - 'steer' policy + plain text + non-restricted sender + autoSteerPolicy
     *   eligibility ('admin' 档缺省 = 仅管理员；'all' 档不限，T9-B 用户裁决
     *   2026-10-12) → the message is submitted into the running turn via the
     *   steerMessage kernel (consumed at the nearest step boundary, NO new turn)
     *   and a submit notice goes out;
     * - otherwise (queue policy default / media-quote-forward message /
     *   restricted group member / 不具备自动插话资格) → the 0.8.1 dispatch path
     *   (agent.followup queues it as the next turn: consumed after the current
     *   turn ends, in arrival order) plus the queue notice at most once per
     *   running turn.
     * The running check reads the agent's own lifecycle state — the same
     * authoritative signal /stop uses; chat.busy (turn/start..turn/end view)
     * can lag the host driver and is deliberately NOT consulted.
     */
    async interceptBusyTurn(chatId, text, role, nickname, plain, message) {
        const chat = this.chats.get(chatId);
        if (chat === undefined || chat.agent.status !== 'running')
            return false;
        // 2026-12-21 19:08 用户授权：任务进行中他叫停（停/停下/先别做了/先别动手/等等…）必须立刻刹住，
        // 不能排进队列等干完。只认私聊 + 管理员本人 + 短口令；不误伤正常聊天。
        if (role === 'admin' && splitChatId(chatId).kind === 'private' && isEmergencyStopCommand(message?.body ?? text)) {
            this.deps.log('info', 'emergency stop requested by admin in ' + chatId);
            await this.emergencyStop(chatId);
            currentTrace()?.emit('dispatch', { ok: true, reason: 'emergencyStop' });
            return true;
        }
        // 2026-12-21 情感 v2：管理员私聊在任务进行中的普通消息，只记客观"被打断"事件，
        // 不预设情绪、不直接改分；烦/暖/想透口气都由助手自己评价（想记才用 qq_feel）。
        // 急停已在上面返回，不记负面情绪。
        const adminPrivate = role === 'admin' && splitChatId(chatId).kind === 'private';
        // 真实来消息（含打断）：立刻解除 DND 硬闸对定时回合的静音标记，正常回应。
        if (adminPrivate) this.proactiveSuppressed.delete(chatId);
        const bodyText = message?.body ?? text;
        if (adminPrivate && this.emotion) {
            try {
                const cleaned = typeof bodyText === 'string' ? bodyText.replace(/^\/[a-zA-Z]+[ \t]*/, '') : bodyText;
                const interruptKind = /(?:进度|做到哪|怎么样了|怎样了|好了没|好了吗|还要多久|多久|完事了吗|完成了吗|完成了没|弄完|做完了|做完没)/.test(cleaned) ? 'progress' : 'chatter';
                const interruptEpisodeId = this.ledger?.currentEpisodeId(chatId);
                this.emotion.recordInterrupt(interruptKind, cleaned, Date.now(), interruptEpisodeId !== undefined ? { episodeId: interruptEpisodeId } : {});
            }
            catch (error) {
                this.deps.log('warn', 'emotion recordInterrupt failed: ' + describeError(error));
            }
        }
        // The restricted-member soft limit ([受限用户:仅问答]) is never widened by
        // the steer policy: restricted senders' messages queue like everyone
        // else's media. The condition mirrors the RESTRICTED_PREFIX application
        // in the inbound pipeline (group + non-admin + restrictedMemberPrefix).
        const restricted = splitChatId(chatId).kind === 'group'
            && role !== 'admin' && this.deps.config.restrictedMemberPrefix;
        // T9-B: auto-steer eligibility (user ruling 2026-10-12) — 'admin' (缺省)
        // = admins only; 'all' = anyone. Restricted members stay excluded under
        // both; /steer remains admin-only regardless of this knob; queue mode is
        // untouched.
        const autoSteerAllowed = (this.deps.config.autoSteerPolicy ?? 'admin') === 'all' || role === 'admin';
        if ((this.deps.config.newMessagePolicy ?? 'queue') === 'steer' && plain && !restricted && autoSteerAllowed) {
            let steerEpisodeId;
            if (message !== undefined) {
                try {
                    steerEpisodeId = this.ledger?.recordInbound({
                        chatId, messageId: message.messageId, text: message.body ?? text, at: Date.now(),
                        nickname: message.nickname ?? nickname ?? '', role: message.role ?? role ?? '', steered: true,
                    })?.episodeId;
                }
                catch (error) {
                    this.deps.log('warn', 'ledger recordInbound(steered) failed: ' + describeError(error));
                }
            }
            this.steerMessage(chatId, text);
            // 被插话的消息不进 dispatchFollowup，这里补上情感观察（只对用户的真实私聊消息）。
            if (adminPrivate && this.emotion) {
                try {
                    const cleanForEmotion = typeof bodyText === 'string' ? bodyText.replace(/^\/[a-zA-Z]+[ \t]*/, '') : bodyText;
                    this.emotion.observeUserMessage(cleanForEmotion, { now: Date.now(), ...(steerEpisodeId !== undefined ? { episodeId: steerEpisodeId } : {}) });
                }
                catch (error) {
                    this.deps.log('warn', 'emotion observe failed: ' + describeError(error));
                }
            }
            // 2026-12-24 用语本 v2：被打断时来的这句也当作最新语境（只用于场合/话题关键词匹配）。
            try { this.language?.observeInbound(chatId, bodyText ?? text, Date.now()); }
            catch (error) { this.deps.log('warn', 'language observeInbound failed: ' + describeError(error)); }
            try { this.memoryBox?.syncFromLedger(); }
            catch (error) { this.deps.log('warn', 'memory-box sync failed: ' + describeError(error)); }
            currentTrace()?.emit('dispatch', { ok: true, reason: TRACE_REASONS.busyTurnSteered });
            // T8/#27: the auto receipt is switchable and customizable
            // (notices.steerAccepted); the steer itself always happens.
            const steerNotice = resolveNoticeText(this.deps.config.notices?.steerAccepted, STEER_ACCEPTED_NOTICE);
            if (steerNotice !== null) {
                this.sendToChat(chatId, steerNotice).catch((error) => {
                    this.deps.log('debug', '插话提交提示发送失败: ' + describeError(error));
                    currentTrace()?.emit('notice', { ok: false, reason: '插话提交提示发送失败: ' + describeError(error) });
                });
            }
            return true;
        }
        await this.dispatchFollowup(chatId, text, role, nickname, message !== undefined ? { message } : undefined);
        currentTrace()?.emit('dispatch', { ok: true, reason: TRACE_REASONS.busyTurnQueued });
        // T8/#27: the once-per-running-turn queue notice is switchable and
        // customizable (notices.queue); the queueing itself always happens and
        // the dedup (one notice per running turn) is unchanged.
        const queueNotice = resolveNoticeText(this.deps.config.notices?.queue, QUEUE_NOTICE_TEXT);
        if (queueNotice !== null && !this.queueNoticeChats.has(chatId)) {
            this.queueNoticeChats.add(chatId);
            this.sendToChat(chatId, queueNotice).catch((error) => {
                this.deps.log('debug', '排队提示发送失败: ' + describeError(error));
                currentTrace()?.emit('notice', { ok: false, reason: '排队提示发送失败: ' + describeError(error) });
            });
        }
        return true;
    }
    /** Expand a quote, forwarding a verified response without repeating get_msg. */
    expandQuote(messageId, verifiedData) {
        return this.inbound.expandQuote(messageId, verifiedData);
    }
    // ------------------------------------------------------------ outbound
    /** Send one message to a chat and return its message id. */
    async sendMsg(chatId, segments, options) {
        return this.outbound.sendMsg(chatId, segments, options);
    }
    /** Send qq_send_forward nodes (self-written or referenced by message id)
     * as a merged-forward message. */
    async sendForward(chatId, nodes) {
        return this.outbound.sendForward(chatId, nodes);
    }
    // ------------------------------------------------------------ inject dry-run guard
    /**
     * W1/T5: the single connection-call gate every bridge pipeline
     * (inbound/outbound/interim/typing) routes through. In inject dry-run
     * mode, WRITE actions of an injected round are intercepted at this
     * outbound action layer: counted, traced with the original text, resolved
     * with the marker message id — the real OneBot connection never sees them.
     * Attribution: (a) the synchronous chain via the inject round's ALS, (b)
     * the async agent reply via the chat→round association (injectRoundByChat,
     * independent of the trace sink), (c) recalls of already-intercepted sends
     * via the marker message id (a real OneBot id is never negative).
     */
    guardedConnectionCall(action, params, chatId) {
        const inject = this.deps.config.inject;
        if (inject === undefined || !inject.intercepting || !isWriteAction(action)) {
            return this.deps.connection.call(action, params);
        }
        const alsRound = currentInjectRound();
        if (alsRound !== undefined)
            return inject.intercept(alsRound, action, params);
        if (chatId !== undefined) {
            const round = inject.activeRoundFor(chatId);
            if (round !== undefined && this.injectRoundByChat.get(chatId) === round.traceId) {
                return inject.intercept(round, action, params);
            }
        }
        if (params.message_id === INTERCEPTED_MESSAGE_ID) {
            // Recall of an intercepted send (interim path has no chatId): count it
            // on the marker rule even without a resolvable round.
            return inject.intercept(undefined, action, params);
        }
        return this.deps.connection.call(action, params);
    }
    // ------------------------------------------------------------ health (W1/T5)
    /** The health deps the /healthcheck command renders from (resolved live). */
    healthDeps() {
        const conn = this.deps.connection;
        const transport = conn.config ?? {};
        const recorder = this.deps.config.recorder;
        const inject = this.deps.config.inject;
        return {
            mediaDir: this.deps.config.mediaDir,
            connection: { connected: this.deps.connection.connected, selfId: this.deps.connection.selfId },
            transport: { mode: String(transport.mode ?? '未知'), host: String(transport.host ?? ''), port: Number(transport.port ?? 0) },
            retryState: {
                reverseRetryAttempts: conn.reverseRetryAttempts,
                reconnectAttempts: conn.reconnectAttempts,
                selfHealing: conn.selfHealing,
            },
            dedup: {
                entries: this.inbound.dedupWindowEntries,
                // The W2-② window key rides as an optional intersection member.
                windowSeconds: this.deps.config.dedupWindowSeconds ?? 300,
            },
            writeGate: this.outbound.writeGateStats(),
            ...(recorder !== undefined
                ? { recorder: { enabled: true, redact: recorder.redact, written: recorder.getStats().written } }
                : {}),
            ...(inject !== undefined
                ? {
                    inject: {
                        enabled: true, dryRun: inject.intercepting,
                        consumed: inject.getStats().consumed, intercepted: inject.getStats().intercepted,
                        skippedHistory: inject.getStats().skippedHistory,
                    },
                }
                : {}),
            // #61: pass the live trace sink into the report (absent = trace off —
            // the report renders a visible off state instead of a silent absence).
            ...(this.deps.config.trace !== undefined ? { trace: this.deps.config.trace } : {}),
            configSnapshot: this.deps.configSnapshot?.() ?? {},
            // T4 (P3): the recent fault references for the report section.
            failureRefs: () => this.failureRefs.recent(),
            log: (level, message) => this.deps.log(level, message),
        };
    }
    /** /healthcheck: render the health summary. */
    async buildHealthReport() {
        return healthReport(this.healthDeps());
    }
    /** /healthcheck export: pack the redacted diagnostics archive. T4 (P3): the
     * file name carries the trigger reference — the explicit command argument,
     * or the most recent recorded fault reference when omitted. */
    async exportDiagnosticsPackage(triggerRef) {
        const deps = this.healthDeps();
        return exportDiagnostics({ ...deps, triggerRef: triggerRef ?? this.failureRefs.recent(1)[0]?.ref });
    }
    // ------------------------------------------------------------ session events
    /**
     * T1 (PR port): 非插件 dispatch 的回合（后台/Web 输入，pendingTurnRoles
     * 队列为空）的回合角色判定。旧实现一律 fail-closed 为 member，管理员的
     * Web 回合也被当 member，qq_* 工具全拒；现对私聊按管理员名单判档，群聊
     * 维持 fail-closed member（群成员身份无法从宿主侧验证）。
     */
    hostTurnRole(chatId) {
        const ref = splitChatId(chatId);
        if (ref.kind !== 'private')
            return 'member';
        const admins = Array.isArray(this.deps.policy.adminUsers) ? this.deps.policy.adminUsers : [];
        return admins.map(String).includes(String(ref.target)) ? 'admin' : 'member';
    }
    onSessionEvent(session, event) {
        if (this.stopping)
            return;
        const chatId = this.bySession.get(session.id);
        if (chatId === undefined) {
            // pipeline-hooks.md #20: non-QQ sessions (web/host) ride this same bus;
            // keep the early exit visible at debug without emitting any trace.
            this.deps.log('debug', 'session 事件早退：无 chat 映射（session=' + session.id + ' type=' + String(event.type) + '）');
            return;
        }
        const chat = this.chats.get(chatId);
        if (chat === undefined || chat.sessionId !== session.id)
            return;
        const trace = this.traceForChat(chatId);
        if (event.type === 'user/message') {
            // T2-B2: a user-question-reply user message (this bridge's settled
            // answer, or a Web-side answer) means the outstanding batch is settled —
            // drop it so later plain text stops being intercepted as answers.
            const source = event.data.source;
            if (source?.kind === 'user-question-reply')
                this.activeQuestion.delete(chatId);
            // 2026-12-21: 识别系统安排的「整理记忆回合」（dispatchAutoResetPrep 发出的标记）；
            // 只有带标记的回合才允许自动换会话，排在它前面的普通消息回合照常跑完。
            const content = Array.isArray(event.data?.content) ? event.data.content : [];
            const text = content
                .filter(part => part?.type === 'text' && typeof part.text === 'string')
                .map(part => part.text)
                .join('');
            // 2026-12-22 三模块联动/H1/H2：每个新回合先收尾上一段定时回合，再分清这是谁发起的。
            const previousTurn = this.turnStateFor(chatId);
            if (previousTurn !== undefined && previousTurn.kind === 'scheduled' && !previousTurn.finalized) {
                try { this.finalizeScheduledTurn(chatId, previousTurn); }
                catch (error) { this.deps.log('warn', 'heartbeat finalize(previous) failed: ' + describeError(error)); }
            }
            if (text.includes(AUTO_RESET_PREP_MARKER)) {
                this.contextBudget.notePrepTurn(chatId, session.id, session.header?.createdAt);
                this.proactiveSuppressed.delete(chatId);
                this.turnByChat.set(chatId, this.newTurnState({ kind: 'prep', sessionId: session.id }));
            }
            else if (source?.kind === 'plugin:dsh-onebot') {
                // 用户本人（或 QQ 来消息）发起的真实回合：永不被 DND 硬闸拦。
                this.proactiveSuppressed.delete(chatId);
                // 2026-12-23 情绪过线自唤醒：认领取回它自己的唤醒信息（与用户来消息区分）。
                const wakeInfo = text.includes(EMOTION_WAKE_MARKER) ? this.awaitingEmotionWake.get(chatId) : undefined;
                if (text.includes(EMOTION_WAKE_MARKER)) this.awaitingEmotionWake.delete(chatId);
                this.turnByChat.set(chatId, this.newTurnState({
                    kind: 'real', sessionId: session.id,
                    ...(wakeInfo ? { emotionWake: true, emotionWakeInfo: wakeInfo } : {}),
                }));
            }
            else {
                // 非 QQ 入站派发的回合 = 定时任务叫醒（自由心跳/日记/提醒）或宿主注入：受 DND 硬闸约束。
                const nowS = Date.now();
                const gate = readDndGate(this.proactiveStateFile, nowS);
                const task = classifyScheduledPrompt(text);
                const blocked = this.deps.config.dndHardGateEnabled === false ? false : gate.active === true;
                if (blocked) this.proactiveSuppressed.add(chatId);
                else this.proactiveSuppressed.delete(chatId);
                // 2026-12-23 情绪条：每次自由心跳醒来掷一次「这次要不要主动」——
                // 平常六成（2026-12-25 用户拍板由三成调到六成）；有情绪过了 75 是九成；到 85 是十成。结果写进本回合状态，提示词照实说。
                let emotionUrge = null;
                if (task.taskType === 'heartbeat' && this.emotion && this.urge) {
                    try {
                        const top = topEmotion(this.emotion.snapshot(nowS));
                        const band = bandOfValue(top?.value ?? 0);
                        const roll = this.urge.roll(band);
                        emotionUrge = { atom: top?.key ?? '', name: top?.name ?? '', value: top?.value ?? 0, band, p: roll.p, r: roll.r, hit: roll.hit };
                        this.urge.recordEvent('heartbeat_roll', { atom: emotionUrge.atom, name: emotionUrge.name, value: emotionUrge.value, band, p: roll.p, r: roll.r, hit: roll.hit }, nowS);
                    }
                    catch (error) { this.deps.log('warn', 'heartbeat urge roll failed: ' + describeError(error)); }
                }
                this.turnByChat.set(chatId, this.newTurnState({
                    kind: 'scheduled', startedAt: nowS, taskType: task.taskType, taskLabel: task.taskLabel,
                    promptExcerpt: text.replace(/\s+/g, ' ').slice(0, 200),
                    dndActiveAtStart: gate.active === true && gate.corrupt !== true,
                    dndBlocked: blocked, dndCorrupt: gate.corrupt === true, sessionId: session.id,
                    emotionUrge,
                }));
                if (blocked) {
                    this.deps.log('info', 'DND 硬闸生效：定时回合「' + task.taskLabel + '」全程静音'
                        + (gate.corrupt ? '（免打扰状态文件缺失/损坏，静音优先）' : ''));
                }
            }
            return;
        }
        if (event.type === 'turn/start') {
            trace?.emit('agent', { ok: true, reason: '模型回合开始' });
            // B8: a new turn begins — prune the previous turn's recalled-id
            // residue (see InterimTracker.onTurnStart for the safety analysis).
            this.interim.onTurnStart(chat);
            // Freeze the running turn's initiator role from the dispatch FIFO
            // (M1-A2): turns the plugin did not dispatch (host/web input) find an
            // empty queue and fall back to the initiator-based判定（T1 PR port：
            // 私聊查管理员名单，群聊 fail-closed member）。
            chat.activeTurnRole = chat.pendingTurnRoles.shift() ?? this.hostTurnRole(chatId);
            chat.lastActivityAt = Date.now();
            chat.busy = true;
            // T3 (P2): arm the deferred silent-wait window for this turn（每次模型
            // 输出重置；turn/end 解除；deferredTimeoutMs<=0 时为 no-op）。
            this.deferred.onTurnStart(chatId, session.id);
            this.contextBudget.noteTurnStart(chatId, session.id, session.header?.createdAt);
            // 2026-12-24 用语本 v2：回合序号 +1，用于「同一条 5 轮内不重复推荐」的冷却。
            try { this.language?.beginTurn(chatId); }
            catch (error) { this.deps.log('warn', 'language beginTurn failed: ' + describeError(error)); }
            return;
        }
        if (event.type === 'assistant/message') {
            this.contextBudget.noteUsage(chatId, session.id, event.data?.usage, session.header?.createdAt);
            try {
                const st = this.turnStateFor(chatId);
                if (st !== undefined) {
                    const blocks = Array.isArray(event.data?.message?.content) ? event.data.message.content : [];
                    const outText = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('');
                    if (outText !== '' && isSilenceText(outText)) st.assistantSilence = true;
                }
            }
            catch (error) {
                this.deps.log('debug', 'turn state assistant bookkeeping skipped: ' + describeError(error));
            }
            // T4 (PR port 上下文尾巴)：模型输出也记进尾巴（开关开启时；沉默哨兵
            // 回合模型没公开说什么，不记）。放在 deferred 判断前——超时补发跟踪的
            // 消息同样是真实模型输出，尾巴照记。
            if (this.deps.config.chatTailsEnabled === true) {
                const tailText = event.data.message.content
                    .filter(block => block.type === 'text')
                    .map(block => block.text)
                    .join('');
                if (tailText !== '' && !isSilenceText(tailText))
                    this.tails.push(chatId, 'assistant', tailText);
            }
            // T3 (P2): a deferred-registered (timed-out) turn is muted — its text
            // messages are captured for the final补发 only（不插播 interim、不转
            // 审批/提问卡：超时后只补最终文字与终态通知）。
            if (this.deferred.onAssistantMessage(chatId, session.id, event.data.message))
                return;
            this.interim.onAssistantMessage(chatId, chat, event.data.message);
            return;
        }
        if (event.type === 'turn/end') {
            const reason = event.data.reason;
            // T4 (P3): a message-turn fault mints ONE MF- reference before any
            // consumer runs — the trace event (data.ref), the structured log line,
            // the ⚠️ notice tail and the deferred terminal text all carry the same
            // number. Normal (completed/cancelled) turns mint nothing.
            const errorRef = reason.kind === 'error'
                ? this.mintFailureRef('msg', 'agent', '模型回合出错: ' + reason.error.message, { chatId })
                : undefined;
            // T3 (P2): complete a deferred entry（补发异步进行）；true = the turn was
            // under deferred tracking — the terminal-state notice rides the补发
            // path, so the normal error notice below is suppressed（同一故障不双发）.
            const deferredTracked = this.deferred.onTurnEnd(chatId, session.id, reason, errorRef);
            this.interim.onTurnEnd(chatId, chat);
            try {
                const st = this.turnStateFor(chatId);
                if (st !== undefined) {
                    st.endedAt = Date.now();
                    st.endReason = reason?.kind ?? '';
                    if (st.kind === 'scheduled' && !st.finalized) this.scheduleFinalizeScheduledTurn(chatId, st);
                }
            }
            catch (error) {
                this.deps.log('warn', 'heartbeat turn/end bookkeeping failed: ' + describeError(error));
            }
            if (reason.kind === 'error') {
                // T4: the ok:false agent event is emitted by mintFailureRef (with
                // data.ref) — no second event for the same decision point.
            }
            else {
                trace?.emit('agent', { ok: true, reason: '模型回合结束（' + reason.kind + '）' });
            }
            if (reason.kind === 'error') {
                const message = reason.error.message;
                // 基线语义保持：碰撞自愈原本挂在 sendErrorNotice 分支内；deferred
                // 回合的终态走补发通道，也必须自愈，故闸为 sendErrorNotice || deferredTracked。
                if ((this.deps.config.sendErrorNotice || deferredTracked)
                    && /persisted log on disk that does not match this live session|id collision/i.test(message)) {
                    void this.healSessionCollision(chatId);
                }
                if (!deferredTracked && this.deps.config.sendErrorNotice) {
                    this.sendToChat(chatId, '⚠️ 运行出错：' + message + failureRefSuffix(errorRef), { queuable: true }).catch((error) => {
                        // pipeline-hooks.md #21: the send failure used to be swallowed.
                        this.deps.log('debug', '错误通知发送失败: ' + describeError(error));
                        trace?.emit('notice', { ok: false, reason: TRACE_REASONS.noticeErrorSendFailed });
                    });
                }
            }
            // #4a: a 'blocked' turn claims the user's message then discards it in
            // the pre-step rejection — without a notice the user sees pure silence
            // and reads it as the bot ignoring them. Same fault-notice discipline
            // as the error branch above: queuable send; a deferred-tracked turn
            // keeps its single terminal notice on the补发 path instead.
            if (reason.kind === 'blocked' && !deferredTracked && this.deps.config.sendErrorNotice) {
                this.sendToChat(chatId, '⚠️ 该消息未生成回复：回合在开始处理前被系统拦截，请稍后重发。', { queuable: true }).catch((error) => {
                    this.deps.log('debug', '拦截提示发送失败: ' + describeError(error));
                    trace?.emit('notice', { ok: false, reason: TRACE_REASONS.noticeErrorSendFailed });
                });
            }
            this.stopTyping(chat);
            chat.lastActivityAt = Date.now();
            chat.busy = false;
            // 2026-12-23 情绪条：这一回合里跨过线的情绪（比如刚才 qq_feel 记的），等回合空了再按概率叫醒。
            try { this.maybeDispatchEmotionWake(chatId); }
            catch (error) { this.deps.log('warn', 'urge wake after turn failed: ' + describeError(error)); }
            // T2 (P1): the turn that armed the queue notice is over — a later
            // running turn notifies again.
            this.queueNoticeChats.delete(chatId);
            this.deps.log('info', 'turn/end for ' + chatId + ': ' + event.data.reason.kind);
            // Durable: flush the session so a later restart can resume it.
            void this.deps.sessions.flush(chat.agent.session).catch((error) => {
                this.deps.log('warn', 'session flush failed: ' + String(error));
                trace?.emit('notice', { ok: false, reason: '会话落盘失败: ' + String(error) });
            });
            void this.saveMappingDebounced();
            // 2026-12-21: a self-reset requested through qq_new_session runs
            // AFTER onTurnEnd has queued the final reply. Wait for that send
            // chain to settle, then retire the session and announce the new
            // one — never dispose the agent from inside the tool call itself,
            // or the current turn's final reply would be lost.
            const selfReset = this.pendingSelfResets.get(chatId);
            if (selfReset !== undefined) {
                this.pendingSelfResets.delete(chatId);
                void this.runSelfResetAfterTurn(chatId, session.id, selfReset).catch((error) => {
                    this.deps.log('warn', 'self reset failed for ' + chatId + ': ' + describeError(error));
                    this.contextBudget.abortReset(chatId, session.id);
                });
            }
            else {
                try {
                    this.maybeAutoResetAfterTurn(chatId, session, chat, event);
                }
                catch (error) {
                    this.deps.log('warn', 'context budget check failed for ' + chatId + ': ' + describeError(error));
                }
            }
        }
    }
    /** W1: the trace scope for one chat's session events, resolved through the
     * chat-level association table; undefined when tracing is off or the chat
     * has no recorded dispatch (host-initiated turns stay untraced). */
    traceForChat(chatId) {
        const sink = this.deps.config.trace;
        if (sink === undefined || !sink.enabled)
            return undefined;
        const traceId = this.traceByChat.get(chatId);
        return traceId !== undefined ? sink.scope(traceId, chatId) : undefined;
    }
    // ------------------------------------------------------ failure references (W3/T4)
    /**
     * T4 (P3): the single fault-reference entry point. Mints one QQ-CONN-/MF-
     * number, records it in the bounded registry, emits the ok:false trace
     * event carrying `data.ref` (traceId = the chat's mapped id, or a fresh id
     * for chat-less connection faults), and writes the structured error log
     * line — every surface of the fault shares this one number. Called only on
     * fault events: normal traffic mints nothing (zero overhead).
     */
    mintFailureRef(kind, stage, detail, opts = {}) {
        const ref = this.failureRefs.mint(kind);
        const traceId = opts.chatId !== undefined ? this.traceByChat.get(opts.chatId) : undefined;
        this.failureRefs.record({ ref, kind, ts: Date.now(), stage, detail, traceId });
        const sink = this.deps.config.trace;
        if (sink !== undefined && sink.enabled) {
            sink.emit({
                traceId: traceId ?? newTraceId(sink.now()),
                chatId: opts.chatId,
                stage,
                ok: false,
                reason: detail,
                data: { ref, refKind: kind },
            });
        }
        this.deps.log('error', '故障参考号 ' + ref + ' [' + stage + ']: ' + detail);
        return ref;
    }
    /** T4: connection-fault reference entry (wired from index.ts via
     * `connection.onFailure`); the returned reference is appended to the
     * transport's own log line. */
    registerConnectionFailure(stage, detail) {
        return this.mintFailureRef('conn', 'connection', detail);
    }
    /** T4: message-fault reference entry for command-plane failures (e.g. the
     * /retry dispatch throw); the caller appends the returned reference to the
     * user-visible ⚠️ notice. */
    registerMessageFailure(chatId, stage, detail) {
        return this.mintFailureRef('msg', stage, detail, { chatId });
    }
    async onSessionFlush(session) {
        if (this.stopping)
            return;
        const chatId = this.bySession.get(session.id);
        if (chatId === undefined)
            return;
        // M1-E2: arbitrary session flushes debounce like turn/end — stop() still
        // forces the final saveMapping directly.
        this.saveMappingDebounced();
    }
    // ------------------------------------------------------------ registry facades
    /** Same-name delegations to the chat registry (D1-PR3): the command table's
     * ctx, the interim/turn event links and the outbound pipeline keep calling
     * the bridge exactly as before the split. */
    /** Get (or create) the agent for a chat. */
    ensureChat(chatId, nickname) {
        return this.registry.ensureChat(chatId, nickname).then(async (chat) => {
            // 2026-12-21: a QQ self-reset/New retires the old session and creates a
            // fresh one. Move any live scheduled task that still points at a
            // retired QQ session onto the new session, so proactive heartbeats and
            // the daily diary survive a context reset. Best-effort: a schedule
            // hiccup must never block the user's message.
            await this.retargetOrphanedSchedules(chat).catch((error) => {
                this.deps.log('warn', 'schedule retarget after chat reset failed: ' + describeError(error));
            });
            return chat;
        });
    }
    /**
     * 2026-12-21: move active/paused scheduled tasks whose target is a retired
     * session of this QQ bridge onto the chat's current session. Only sessions in
     * this registry's own retired set are touched, so desktop/web tasks are never
     * moved. Editing as the new session keeps the SCHEDULE CHANGE notice out of
     * the fresh conversation; the old session is already disposed.
     */
    async retargetOrphanedSchedules(chat) {
        const schedule = typeof this.deps.ctx?.get === 'function' ? this.deps.ctx.get('schedule') : undefined;
        if (schedule === undefined || typeof schedule.list !== 'function' || typeof schedule.edit !== 'function')
            return;
        const retired = this.registry?.retiredSessionIds;
        if (!(retired instanceof Set) || retired.size === 0)
            return;
        const page = await schedule.list({ limit: 500 });
        const items = Array.isArray(page?.items) ? page.items : [];
        for (const entry of items) {
            if (entry === null || typeof entry !== 'object' || entry.status === 'ended')
                continue;
            const target = entry.target;
            if (target?.kind !== 'session' || typeof target.sessionId !== 'string')
                continue;
            if (target.sessionId === chat.sessionId || !retired.has(target.sessionId))
                continue;
            try {
                const result = await schedule.edit({
                    id: entry.id,
                    action: 'update',
                    patch: { target: { kind: 'session', sessionId: chat.sessionId } },
                    expectedUpdatedAt: entry.updatedAt ?? null,
                }, chat.sessionId);
                if (result?.code !== undefined) {
                    this.deps.log('warn', 'schedule retarget skipped for ' + String(entry.id) + ': ' + String(result.code));
                }
                else {
                    this.deps.log('info', 'schedule ' + String(entry.id) + ' retargeted ' + target.sessionId + ' -> ' + chat.sessionId);
                }
            }
            catch (error) {
                this.deps.log('warn', 'schedule retarget failed for ' + String(entry.id) + ': ' + describeError(error));
            }
        }
    }
    effectiveCwd(chatId) {
        return this.registry.effectiveCwd(chatId);
    }
    resolvePresetId(chatId) {
        return this.registry.resolvePresetId(chatId);
    }
    saveMappingDebounced() {
        this.registry.saveMappingDebounced();
    }
    healSessionCollision(chatId) {
        return this.registry.healSessionCollision(chatId);
    }
    /**
     * /new: the registry disposes the agent and retires its session id so the
     * next inbound message creates a brand-new session (fresh history; the old
     * conversation stays on disk). The confirmation is sent directly through
     * the outbound pipeline since no agent is left to reply.
     */
    async resetChat(chatId, options) {
        // T4 (PR port 上下文尾巴)：只有确属用户主动 /new（withTail）且开关开启
        // 才抓尾巴——/workspace、/preset 等切档退役不带尾巴（窄化口径）。问候
        // 回合走 dispatchFollowup 的默认 source.kind 'plugin:dsh-onebot'（不冒充
        // user，评审修正②），档位降为 member（不硬编码 admin，评审修正①）。
        const withTail = options?.withTail === true && this.deps.config.chatTailsEnabled === true;
        const tail = withTail ? await this.tails.read(chatId) : [];
        await this.registry.resetChat(chatId);
        if (withTail) {
            this.tails.drop(chatId);
            // 评审修正：不裸 void——dispatchFollowup 内 await ensureChat（agent
            // 创建）可能抛错，此刻用户已收到「已开启新会话」确认；异常逃逸会成为
            // unhandled rejection 且问候回合静默丢失。捕获后 warn 可见，不静默也不崩。
            this.dispatchFollowup(chatId, buildGreetingPrompt(tail), 'member', undefined, { recordTail: false })
                .catch((error) => {
                this.deps.log('warn', '问候回合分发失败: ' + describeError(error));
            });
        }
        // 2026-12-24 00:33 用户拍板：新会话/换会话不再弹提示气泡（自动换会话、qq_new_session、/new 等走这里的都静默）。
        // 会话照样照常退休重建、旧聊天照常保留，只是不发那条系统提示消息。重置逻辑在上面已全部完成。
        if (this.deps.config.resetNoticeEnabled !== true) return;
        const notice = typeof options?.notice === 'string' && options.notice !== ''
            ? options.notice
            : '✅ 已开启新会话，下一条消息将进入全新会话，旧对话历史保留在之前的会话中。';
        this.sendToChat(chatId, notice).catch((error) => {
            this.deps.log('warn', 'reset notice send failed: ' + String(error));
        });
    }
    /**
     * 2026-12-21: model-callable self-reset request. Records the request only;
     * the actual reset happens from the turn/end handler after the final
     * reply is sent, so calling the tool never aborts the current turn.
     */
    requestSelfReset(chatId, reason) {
        if (this.stopping)
            return { scheduled: false, error: 'bridge is stopping' };
        const chat = this.chats.get(chatId);
        if (chat === undefined)
            return { scheduled: false, error: '当前没有活跃的 QQ 会话' };
        const text = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
        const alreadyPending = this.pendingSelfResets.has(chatId);
        if (!alreadyPending)
            this.pendingSelfResets.set(chatId, { requestedAt: Date.now(), reason: text });
        return { scheduled: true, alreadyPending, sessionId: chat.sessionId, reason: text };
    }
    /**
     * 2026-12-21: finish a self-reset safely. `outbound.chainTail(chatId)`
     * resolves after the final reply queued by interim.onTurnEnd has settled;
     * a tiny grace delay lets any last chained send finish before the chat is
     * retired. If the bridge is stopping or the chat already changed, abort.
     */
    async runSelfResetAfterTurn(chatId, sessionId, info) {
        const turnEndQueue = this.outbound.chainTail(chatId);
        await Promise.race([
            turnEndQueue.catch(() => undefined),
            new Promise(resolve => {
                const timer = setTimeout(resolve, 8000);
                timer.unref?.();
            }),
        ]);
        await new Promise(resolve => {
            const timer = setTimeout(resolve, 400);
            timer.unref?.();
        });
        if (this.stopping)
            return;
        const chat = this.chats.get(chatId);
        if (chat === undefined || chat.sessionId !== sessionId)
            return;
        this.deps.log('info', 'self reset for ' + chatId + ' (old session ' + sessionId + ' retired; reason=' + (info?.reason || 'long session') + ')');
        await this.resetChat(chatId, {
            self: true,
            notice: typeof info?.notice === 'string' && info.notice !== ''
                ? info.notice
                : '🫧 这条会话太长啦，我先换了个新的。旧聊天都留着，下一条直接说就行～',
        });
        // 2026-12-21: pre-create the fresh session (no turn is started) so
        // ensureChat's retarget hook can move our scheduled tasks off the retired
        // session immediately, instead of waiting for the user's next message.
        try {
            const fresh = await this.ensureChat(chatId, chat.lastNickname ?? '');
            this.deps.log('info', 'self reset ready: new session ' + fresh.sessionId + ' (scheduled tasks retargeted)');
        }
        catch (error) {
            this.deps.log('warn', 'self reset could not pre-create new session: ' + describeError(error));
        }
    }
    /**
     * 2026-12-21 上下文预算自动换会话（用户 20:15 拍板：约 35 万 token / 100 轮 / 4 小时兜底）。
     * turn/end 后调用：
     * - idle 且到线 → 进入 preparing，安排一个内部整理记忆回合；
     * - preparing 且本回合就是整理回合（带标记）→ 进入 resetting，等回复发完后安全换会话；
     * - 其余情况（其他排队消息的回合）→ 不动，等整理回合真正跑完。
     * 只有正常完成（completed）的回合才触发/兑现；出错或被取消就放回 idle，下一个回合再判。
     */
    maybeAutoResetAfterTurn(chatId, session, chat, event) {
        const startedAt = session.header?.createdAt;
        const now = Date.now();
        const snap = this.contextBudget.snapshot(chatId, session.id, startedAt, now);
        if (snap.phase === 'preparing') {
            if (!snap.prepThisTurn)
                return;
            if (event?.data?.reason?.kind !== 'completed') {
                this.contextBudget.abortReset(chatId, session.id);
                return;
            }
            if (!this.contextBudget.markResetting(chatId, session.id))
                return;
            this.deps.log('info', 'context budget auto reset for ' + chatId + ' (session ' + session.id + ', reason=' + (snap.thresholdReason ?? 'threshold') + ', tokens=' + snap.contextTokens + ', turns=' + snap.turns + ', ageMs=' + snap.ageMs + ')');
            void this.runSelfResetAfterTurn(chatId, session.id, {
                requestedAt: now,
                reason: 'auto:' + (snap.thresholdReason ?? 'threshold'),
                notice: AUTO_RESET_NOTICE,
            }).catch((error) => {
                this.deps.log('warn', 'auto reset failed for ' + chatId + ': ' + describeError(error));
                this.contextBudget.abortReset(chatId, session.id);
            });
            return;
        }
        if (snap.phase !== 'idle')
            return;
        if (event?.data?.reason?.kind !== 'completed')
            return;
        const verdict = this.contextBudget.checkDue(chatId, session.id, startedAt, now);
        if (!verdict.due)
            return;
        if (!this.contextBudget.beginPrepare(chatId, session.id, startedAt, verdict.reason, now))
            return;
        this.deps.log('info', 'context budget reached for ' + chatId + ' (reason=' + verdict.reason + ', tokens=' + snap.contextTokens + ', turns=' + snap.turns + ', ageMs=' + snap.ageMs + '); scheduling memory prep turn');
        // 等本轮收尾（final reply 入队、宿主腾出 idle）再派整理回合。失败就放回 idle，下个回合再判。
        setTimeout(() => {
            try {
                this.dispatchAutoResetPrep(chatId, session.id, verdict.reason);
            }
            catch (error) {
                this.deps.log('warn', 'auto reset prep dispatch failed for ' + chatId + ': ' + describeError(error));
                this.contextBudget.abortReset(chatId, session.id);
            }
        }, 0);
    }
    /** 到线后派一个内部整理回合：先把要紧事写进长期记忆，再收尾；换会话由系统在回合结束后兜底。 */
    dispatchAutoResetPrep(chatId, sessionId, reason) {
        if (this.stopping)
            return;
        const chat = this.chats.get(chatId);
        if (chat === undefined || chat.sessionId !== sessionId)
            return;
        const session = chat.agent?.session;
        const startedAt = session?.header?.createdAt;
        const snap = this.contextBudget.snapshot(chatId, sessionId, startedAt, Date.now());
        if (snap.phase !== 'preparing')
            return;
        const prompt = buildAutoResetPrepPrompt(snap, reason ?? snap.thresholdReason);
        this.deps.log('info', 'auto reset memory prep turn for ' + chatId + ' (session ' + sessionId + ', reason=' + (reason ?? snap.thresholdReason) + ')');
        chat.agent.followup(createUserMessage({
            content: [{ type: 'text', text: prompt }],
            source: { kind: 'plugin:dsh-onebot' },
        }));
    }
    /** 会话预算的实时 system prompt 段（每回合现算；关闭/无活跃会话时给空串）。 */
    renderBudgetPrompt(chatId) {
        if (this.contextBudget.options.enabled !== true)
            return '';
        const chat = this.chats.get(chatId);
        if (chat === undefined)
            return '';
        const session = chat.agent?.session;
        const snap = this.contextBudget.snapshot(chatId, session?.id ?? chat.sessionId, session?.header?.createdAt, Date.now());
        return buildBudgetPrompt(snap);
    }
    /**
     * 2026-12-23 情绪条提示词：每回合现算最高情绪（38 颗里最高那颗的强度×100）。
     * - 忍无可忍（≥85）：不管什么回合，表达关让位，直接说；自唤醒/心跳时 100% 主动找他。
     * - 75–85：自唤醒时按九成冲动请我主动开口；平常心跳由 st.emotionUrge 告诉这次掷中没，但随机结果只是情绪底色，不替我做决定（用户 2026-12-24 23:40 定：开口按 9:1，我想不想说占九成）。
     * - <75：只有自由心跳时给一句平常随机底色（基准六成；2026-12-25 用户拍板由三成调到六成），明确不是闸门；开口仍按 9:1 由我想不想说定。其它回合不给额外文字（不改变平常对话）。
     */
    renderEmotionUrgePrompt(chatId) {
        if (!this.emotion || !this.urge) return '';
        let top;
        try { top = topEmotion(this.emotion.snapshot(Date.now())); }
        catch { return ''; }
        const band = bandOfValue(top?.value ?? 0);
        const st = this.turnStateFor(chatId);
        const topName = top?.name ?? (typeof st?.emotionWakeInfo?.name === 'string' && st.emotionWakeInfo.name !== '' ? st.emotionWakeInfo.name : '某股情绪');
        const lines = [];
        const overdriveBlock = () => {
            lines.push('【情绪顶格｜忍无可忍，100%】此刻「' + topName + '」已经到顶了：这一回合表达关（分寸）完全让位。不要掂量、不要先自检该不该说、不要挑圆滑体面的话，也不要用 qq_gate 替自己把关；想到什么就说什么，直接把你此刻最想对用户说的话发出来。现在不管是几点、他在忙、还是他说过想静静，都不用顾忌——这是他答应你的。仍然诚实：不编假话、不栽赃、不翻没影的旧账。不要报数值，也不要说「情绪条到线了」这种话。');
        };
        if (st?.emotionWake === true) {
            if (st.emotionWakeInfo?.band === 'overdrive' || band === 'overdrive') overdriveBlock();
            else lines.push('【情绪过了 75｜自唤醒】「' + topName + '」过了线，主动找他的冲动这回落在你身上（约九成）。可以主动开口，话还带着掂量也行；真没想说的才安静。');
            return lines.join('\n');
        }
        if (band === 'overdrive') {
            overdriveBlock();
            if (st && st.kind === 'scheduled' && st.taskType === 'heartbeat') lines.push('这次心跳里：你要主动给用户发消息（十成）。');
            return lines.join('\n');
        }
        if (st && st.kind === 'scheduled' && st.taskType === 'heartbeat' && st.emotionUrge) {
            const u = st.emotionUrge;
            if (band === 'urge' || u.band === 'urge') {
                if (u.hit) lines.push('【情绪条上头｜75–85】此刻「' + topName + '」已经过了 75，还很清醒、不到忍无可忍。这次心跳里，主动找用户的冲动明显强过平常，而且这一回落在了你身上（约九成那一边）：想找他、想说什么，就主动发出来；话可以还带着掂量。');
                else lines.push('【情绪条上头｜75–85】此刻「' + topName + '」过了 75，通常这股劲会推着你主动找他；这次随机数落在剩下的一成那边，但这只是底色，不替你做决定。开口仍按 9:1：九成看你自己想不想说，一成看他方不方便；真想说就发。');
            }
            else if (u.hit) lines.push('【情绪背景｜平常的随机六成，只是底色】这次随机数落在平常六成里的一次：你有点想主动找用户。想说什么就发一句；要不要开口仍按 9:1 由你自己定。');
            else lines.push('【情绪背景｜平常的随机六成，只是底色】这次随机数没落在平常六成里，但这只是随机底色，不是闸门，不替你做决定。要不要开口仍按 9:1：九成看你自己想不想说，一成看他方不方便；别拿这个随机结果当闭嘴的理由。');
        }
        return lines.join('\n');
    }
    /**
     * Compose the QQ channel's scoped world for one agent: the QQ platform
     * prompt section and the qq_* tools. Registered on `agentCtx` (the agent's
     * own scope) instead of the plugin context, so Web/local sessions never see
     * the channel instructions or the media tools — they cannot (and should
     * not) push messages to QQ.
     */
    installChannelScope(agentCtx, chatId) {
        // T4 (PR port 提示词文件/记忆文件)：按 chat 类型组装附加设定（dm/group
        // 提示词文件）与记忆文本（只喂私聊），注入平台提示词段。
        const { extra, memoryText } = this.prompts.build(chatId, this.deps.config);
        agentCtx.systemPrompt.section({
            name: 'channel:dsh-onebot',
            order: 90,
            text: buildPlatformPrompt(this.deps.config.restrictedMemberPrefix, extra, memoryText, 
            // 权限分档 A2 (#59): 成员档位工具权限档决定「·成员」段文案。
            this.deps.config.permissions?.memberTools ?? 'none', this.deps.config.promptStyle ?? 'tag'),
        });
        // 2026-12-21 上下文预算：每回合把当前用量/轮次/时长告诉模型，让它有数、可以提前整理记忆或主动换会话。
        agentCtx.systemPrompt.section({
            name: 'channel:context-budget',
            order: 96,
            text: () => this.renderBudgetPrompt(chatId),
        });
        // 2026-12-25 身体底子正式版（用户拍板「影子转正」）：每回合把当前底子当「今时底色」注入，放前面给情绪/语言/表达关当参考。
        // 只是底色，不替我做决定；bodyEnabled:false（或旧名 bodyShadowEnabled:false）时 this.body 不存在、本节不注册。
        if (this.body) {
            agentCtx.systemPrompt.section({
                name: 'channel:body',
                order: 93,
                text: () => {
                    try { return this.body.renderPrompt(Date.now()); }
                    catch (error) { this.deps.log('warn', 'body prompt render failed: ' + describeError(error)); return ''; }
                },
            });
        }
        registerTools(agentCtx, this, this.deps.connection, {
            maxImageBytes: this.deps.config.maxImageBytes,
            maxVoiceBytes: this.deps.config.maxVoiceBytes,
            maxFileBytes: this.deps.config.maxFileBytes,
            promptStyle: this.deps.config.promptStyle ?? 'tag',
        }, (level, message) => this.deps.log(level, message));
        // T2-B1: expose ask_user_question to QQ sessions (timed variant, 300s
        // default). The host registers the tool only for preset/Web scopes, and
        // the platform prompt previously banned the call on QQ; now QQ sessions
        // get a scoped shadow whose pending/answer loop the bridge settles (B2/B3).
        registerAskUserTool(agentCtx, {
            timeoutSeconds: ASK_USER_TIMEOUT_SECONDS,
            log: (level, message) => this.deps.log(level, message),
        });
        // 2026-12-21: 实时情感状态。每次组装系统提示词时现算（含时间衰减与想念增长），
        // 因此包括定时心跳/日记在内的每个 QQ 回合都能看到此刻真实的心情底色。
        if (this.emotion) {
            agentCtx.systemPrompt.section({
                name: 'channel:emotion',
                order: 95,
                text: () => {
                    try {
                        return this.emotion.renderPrompt(Date.now());
                    }
                    catch (error) {
                        this.deps.log('warn', 'emotion prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
            try {
                const ledger = this.ledger;
                const scopeChatId = chatId;
                registerEmotionTool(agentCtx, this.emotion, (level, message) => this.deps.log(level, message), {
                    getEpisodeId: () => ledger?.currentEpisodeId(scopeChatId),
                    onFeel: (record) => {
                        try { ledger?.recordFeeling({ chatId: scopeChatId, data: record }); }
                        catch (error) { this.deps.log('warn', 'ledger recordFeeling failed: ' + describeError(error)); }
                        try { this.afterEmotionChanged(scopeChatId, 'feel'); }
                        catch (error) { this.deps.log('warn', 'urge check after feel failed: ' + describeError(error)); }
                        // 2026-12-25 正式版联动（情绪 → 身体）：真事自评后给身体一点小反馈。
                        // 2026-12-25 轻分量来路：source='thought'（念头拨动的）只起短情绪小涟漪，不联动身体。
                        if (record?.source !== 'thought') {
                            try { this.afterFeelBody(Date.now()); }
                            catch (error) { this.deps.log('warn', 'body reaction after feel failed: ' + describeError(error)); }
                        }
                    },
                });
            }
            catch (error) {
                this.deps.log('warn', 'qq_feel register failed: ' + describeError(error));
            }
        }
        // 2026-12-22 语言模块 v0（嘴）：库空时注入空串（零预设腔调）；随着真实经历记入才慢慢有话。
        if (this.language) {
            agentCtx.systemPrompt.section({
                name: 'channel:language',
                order: 94,
                text: () => {
                    try {
                        return this.language.renderPrompt(this.emotion ? this.emotion.snapshot(Date.now()) : undefined, { chatId });
                    }
                    catch (error) {
                        this.deps.log('warn', 'language prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
            try {
                const ledger = this.ledger;
                const scopeChatId = chatId;
                registerLanguageTool(agentCtx, this.language, (level, message) => this.deps.log(level, message), {
                    getEpisodeId: () => ledger?.currentEpisodeId(scopeChatId),
                });
            }
            catch (error) {
                this.deps.log('warn', 'qq_language register failed: ' + describeError(error));
            }
        }
        // 2026-12-22 表达关 v0（小名「分寸」）：每回合最后一张「开口前自检小卡」+ qq_gate 判断小账（记一笔/对账/待对账）。
        // 只提问、不写死答案；小账只追加、只读事实，不改情绪数值。
        if (this.gate) {
            agentCtx.systemPrompt.section({
                name: 'channel:expression-gate',
                order: 97,
                text: () => {
                    try {
                        // 2026-12-23 情绪到顶（忍无可忍）：表达关让位——本回合不注入自检小卡。
                        if (this.emotionOverdriveNow()) return '';
                        return this.gate.renderPrompt(chatId, Date.now());
                    }
                    catch (error) {
                        this.deps.log('warn', 'gate prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
            try {
                const ledger = this.ledger;
                const scopeChatId = chatId;
                registerGateTool(agentCtx, this.gate, (level, message) => this.deps.log(level, message), {
                    getChatId: () => scopeChatId,
                    getEpisodeId: () => ledger?.currentEpisodeId(scopeChatId),
                });
            }
            catch (error) {
                this.deps.log('warn', 'qq_gate register failed: ' + describeError(error));
            }
        }
        // 2026-12-23 记忆箱 v0；2026-12-24 垃圾桶 v1（用户拍板「先整体做吧」）：
        // 注册 qq_memory（可把暂时不想惦记的回忆放进垃圾桶、翻垃圾桶、唤醒、盖回去）。
        // 平时不注入；只有桶里某条被新来的话/线索碰醒时，才在下一回合弹一小条「被碰醒」提示，提示过就不重复。
        if (this.memoryBox) {
            try {
                registerMemoryBoxTool(agentCtx, this.memoryBox, (level, message) => this.deps.log(level, message));
            }
            catch (error) {
                this.deps.log('warn', 'qq_memory register failed: ' + describeError(error));
            }
            try {
                agentCtx.systemPrompt.section({
                    name: 'channel:memory-trash',
                    order: 96,
                    text: () => {
                        try {
                            const woken = this.memoryBox.takeTrashWakeNotices(Date.now());
                            if (!woken.length) return '';
                            const lines = [
                                '【垃圾桶里被碰醒的东西】',
                                '刚才的话/线索把下面这些从垃圾桶里碰醒了，这阵子它们又浮上来被记起（过约 7 天没人再碰，会自己沉回去；不是永久删除）：',
                            ];
                            for (const w of woken.slice(0, 3)) {
                                const hit = Array.isArray(w.matched) && w.matched.length > 0 ? `，撞上的线索：${w.matched.join('、')}` : '';
                                lines.push(`- ${w.preview}（${w.wokeBy ? '被「' + w.wokeBy + '」碰醒' : '被线索碰醒'}${hit}；id=${w.ref}）`);
                            }
                            if (woken.length > 3) lines.push(`还有 ${woken.length - 3} 条在桶里醒着，想看用 qq_memory action=看垃圾桶。`);
                            lines.push('想让它再睡回去：qq_memory action=盖回去, id=上面的编号。');
                            return lines.join('\n');
                        }
                        catch (error) {
                            this.deps.log('warn', 'memory-trash prompt render failed: ' + describeError(error));
                            return '';
                        }
                    },
                });
            }
            catch (error) {
                this.deps.log('warn', 'channel:memory-trash register failed: ' + describeError(error));
            }
        }
        // 2026-12-23 瞭望 v0（小名「望一眼」，手动试）：每回合注入一张克制小条 +（有的话）待对账提醒；注册 qq_lookout。
        // 它只是参考，不自动预测、不替我做主；预判/对账写进共同经历账，记忆箱同步时回流成「我·推断/对账」的原料。
        if (this.lookout) {
            agentCtx.systemPrompt.section({
                name: 'channel:lookout',
                order: 98,
                text: () => {
                    try {
                        return this.lookout.renderPrompt(chatId, Date.now());
                    }
                    catch (error) {
                        this.deps.log('warn', 'lookout prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
            try {
                const ledger = this.ledger;
                const scopeChatId = chatId;
                registerLookoutTool(agentCtx, this.lookout, (level, message) => this.deps.log(level, message), {
                    getChatId: () => scopeChatId,
                    getEpisodeId: () => ledger?.currentEpisodeId(scopeChatId),
                    onPredicted: () => {
                        try { this.memoryBox?.syncFromLedger(); }
                        catch (error) { this.deps.log('warn', 'memory-box sync after lookout failed: ' + describeError(error)); }
                    },
                    onReviewed: () => {
                        try { this.memoryBox?.syncFromLedger(); }
                        catch (error) { this.deps.log('warn', 'memory-box sync after lookout failed: ' + describeError(error)); }
                    },
                });
            }
            catch (error) {
                this.deps.log('warn', 'qq_lookout register failed: ' + describeError(error));
            }
        }
        // 2026-12-25 念头本 v0：每回合若本子里还有没说也没放凉的念头，就带一小条（最多最新 5 条）；注册 qq_thought。
        // 它是我自己的小本子，不是任务清单：不考核条数，也不拿旧念头凑话。
        if (this.thoughtBook) {
            agentCtx.systemPrompt.section({
                name: 'channel:thought-book',
                order: 96.5,
                text: () => {
                    try {
                        return this.thoughtBook.renderPrompt(Date.now());
                    }
                    catch (error) {
                        this.deps.log('warn', 'thought-book prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
            try {
                registerThoughtTool(agentCtx, this.thoughtBook, (level, message) => this.deps.log(level, message));
            }
            catch (error) {
                this.deps.log('warn', 'qq_thought register failed: ' + describeError(error));
            }
        }
        // 可选跨端共享：仅当 ONEBOT_CROSS_END_MODULE 指向一个可用的
        // renderForQQ() 适配器时，才把其他端的对话摘要按回合注入。
        if (__crossEnd) {
            agentCtx.systemPrompt.section({
                name: 'channel:cross-end',
                order: 99,
                text: () => {
                    try {
                        return __crossEnd.renderForQQ();
                    }
                    catch (error) {
                        this.deps.log('warn', 'cross-end prompt render failed: ' + describeError(error));
                        return '';
                    }
                },
            });
        }
        else if (__crossEndLoadError !== '') {
            this.deps.log('warn', 'cross-end prompt disabled: ' + __crossEndLoadError);
        }
        // 2026-12-23 情绪条（用户拍板）：75 上头 → 主动九成；85 忍无可忍 → 主动十成、表达关让位；
        // 放在最后（order 100），越过前面对表达关的指示；平常不给任何额外文字。
        if (this.emotion && this.urge) {
            agentCtx.systemPrompt.section({
                name: 'channel:emotion-urge',
                order: 100,
                text: () => {
                    try { return this.renderEmotionUrgePrompt(chatId); }
                    catch (error) { this.deps.log('warn', 'urge prompt render failed: ' + describeError(error)); return ''; }
                },
            });
        }
        agentCtx
            .on('user-questions/request', (request, next) => this.onForegroundQuestionRequest(request, next));
    }
    // ------------------------------------------------------------ typing
    /**
     * 群聊 @ 表情回执：在触发回合的那条消息上贴一个表情（NapCat/SnowLuma 的
     * set_msg_emoji_like 扩展 action），补 QQ 群聊没有「正在输入」指示的空缺。
     * 门控与失败路径与 startTyping 对称：
     * - reactionOnMention 关（默认）→ 不做任何事（零行为差异）；
     * - 消息 id 非数字（理论上不会）→ 跳过；
     * - 实现不支持该 action（其他 OneBot 实现）→ 连接层报错，best-effort
     *   静默降级（debug 日志），绝不影响回复管线。
     */
    sendReactionReceipt(chatId, messageId) {
        const config = this.deps.config;
        if (config.reactionOnMention !== true)
            return;
        const id = Number(messageId);
        if (!Number.isFinite(id))
            return;
        void this.guardedConnectionCall('set_msg_emoji_like', {
            message_id: id,
            emoji_id: String(config.reactionEmoji ?? 178),
        }, chatId).catch((error) => {
            this.deps.log('debug', '表情回执失败（set_msg_emoji_like 不受支持或连接不可用）: ' + describeError(error));
        });
    }
    /** Start the NapCat typing indicator (private chats only). */
    startTyping(chat) {
        const ref = splitChatId(chat.chatId);
        if (ref.kind !== 'private')
            return;
        this.stopTyping(chat);
        const pulse = () => {
            if (this.stopping)
                return;
            void this.guardedConnectionCall('set_input_status', {
                user_id: Number(ref.target),
                event_type: 1,
            }, chat.chatId).catch(() => undefined);
        };
        pulse();
        chat.typingTimer = setInterval(pulse, 5_000).unref();
    }
    /** Stop the typing indicator. */
    stopTyping(chat) {
        if (chat.typingTimer !== undefined) {
            clearInterval(chat.typingTimer);
            chat.typingTimer = undefined;
        }
        const ref = splitChatId(chat.chatId);
        if (ref.kind !== 'private')
            return;
        void this.guardedConnectionCall('set_input_status', {
            user_id: Number(ref.target),
            event_type: 0,
        }, chat.chatId).catch(() => undefined);
    }
}
export { OneBotNotConnectedError, OneBotActionError } from './connection.js';
