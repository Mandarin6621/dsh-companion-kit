/**
 * 2026-12-21 QQ 会话自动轮换（上下文预算）。
 * 用户 20:15 拍板：当前上下文约 35 万 token，或聊满 100 轮、开了 4 小时（兜底）时自动换会话；
 * 换之前先给模型一个「整理记忆回合」把要紧事写进长期记忆，再安全退休旧会话。
 * 纯状态机，不依赖宿主：bridge.js 在 session 事件里喂数、在 turn/end 判定。
 */
export const CONTEXT_BUDGET_DEFAULTS = Object.freeze({
    enabled: true,
    maxContextTokens: 350000,
    maxTurns: 100,
    maxAgeMs: 4 * 60 * 60 * 1000,
});

/** 内部整理回合的标记：bridge 用它识别「这个回合是系统安排来整理记忆的」。 */
export const AUTO_RESET_PREP_MARKER = '[[ONEBOT-AUTO-RESET-PREP]]';

/** 允许用 <=0 关闭单个条件（0 → Infinity，永不触发）；未配置/非法值回落默认。 */
export function budgetOptionsFromConfig(config) {
    const limit = (value, fallback) => {
        if (typeof value !== 'number' || !Number.isFinite(value))
            return fallback;
        return value > 0 ? value : Number.POSITIVE_INFINITY;
    };
    return {
        enabled: config?.contextAutoResetEnabled !== false,
        maxContextTokens: limit(config?.contextAutoResetMaxTokens, CONTEXT_BUDGET_DEFAULTS.maxContextTokens),
        maxTurns: limit(config?.contextAutoResetMaxTurns, CONTEXT_BUDGET_DEFAULTS.maxTurns),
        maxAgeMs: limit(config?.contextAutoResetMaxAgeMs, CONTEXT_BUDGET_DEFAULTS.maxAgeMs),
    };
}

/** 一次模型响应的 usage → 当前上下文大小（token）。totalTokens 在 DSH 的 deepseek 适配器里
 *  就是该次请求的输入（含缓存）+ 输出；缺失时退回分项求和。 */
export function usageTokens(usage) {
    if (usage === null || typeof usage !== 'object')
        return 0;
    if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens) && usage.totalTokens > 0)
        return usage.totalTokens;
    const sum = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
        .reduce((acc, key) => acc + (typeof usage[key] === 'number' && Number.isFinite(usage[key]) && usage[key] > 0 ? usage[key] : 0), 0);
    return sum > 0 ? sum : 0;
}

export class ContextBudget {
    options;
    /** chatId → { sessionId, startedAt, contextTokens, turns, phase, prepThisTurn, thresholdReason } */
    states = new Map();

    constructor(options = {}) {
        this.options = { ...CONTEXT_BUDGET_DEFAULTS, ...options };
    }

    stateOf(chatId, sessionId, startedAt, now = Date.now()) {
        let st = this.states.get(chatId);
        if (st === undefined || st.sessionId !== sessionId) {
            const created = typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0 ? startedAt : now;
            st = {
                sessionId,
                startedAt: Math.min(created, now),
                contextTokens: 0,
                turns: 0,
                phase: 'idle',
                prepThisTurn: false,
                thresholdReason: undefined,
            };
            this.states.set(chatId, st);
        }
        else if (typeof startedAt === 'number' && Number.isFinite(startedAt) && startedAt > 0 && startedAt < st.startedAt) {
            // 首次见到会话时若还没拿到 header.createdAt，先用 now 顶着；拿到真实创建时间后纠正。
            st.startedAt = startedAt;
        }
        return st;
    }

    snapshotOf(st, now) {
        return {
            sessionId: st.sessionId,
            contextTokens: st.contextTokens,
            turns: st.turns,
            startedAt: st.startedAt,
            ageMs: Math.max(0, now - st.startedAt),
            phase: st.phase,
            prepThisTurn: st.prepThisTurn,
            thresholdReason: st.thresholdReason,
            options: { ...this.options },
        };
    }

    /** 回合开始：计一轮（整理回合不计）；prepThisTurn 清零，等本回合的 user/message 再判。 */
    noteTurnStart(chatId, sessionId, startedAt, now = Date.now()) {
        const st = this.stateOf(chatId, sessionId, startedAt, now);
        st.prepThisTurn = false;
        if (st.phase === 'idle')
            st.turns += 1;
        return this.snapshotOf(st, now);
    }

    /** 每次模型响应后更新当前上下文大小（取最新一次请求的 usage）。 */
    noteUsage(chatId, sessionId, usage, startedAt, now = Date.now()) {
        const tokens = usageTokens(usage);
        if (tokens <= 0)
            return;
        const st = this.stateOf(chatId, sessionId, startedAt, now);
        st.contextTokens = tokens;
    }

    /** 看到带 AUTO_RESET_PREP_MARKER 的 user/message：本回合就是系统安排的整理回合。 */
    notePrepTurn(chatId, sessionId, startedAt, now = Date.now()) {
        const st = this.stateOf(chatId, sessionId, startedAt, now);
        st.prepThisTurn = true;
    }

    snapshot(chatId, sessionId, startedAt, now = Date.now()) {
        return this.snapshotOf(this.stateOf(chatId, sessionId, startedAt, now), now);
    }

    /** 是否到线（只在 idle 阶段判）：上下文 ≥ 阈值 > 轮次 ≥ 阈值 > 年龄 ≥ 阈值。 */
    checkDue(chatId, sessionId, startedAt, now = Date.now()) {
        const st = this.stateOf(chatId, sessionId, startedAt, now);
        if (this.options.enabled !== true || st.phase !== 'idle')
            return { due: false, reason: null };
        let reason = null;
        if (st.contextTokens >= this.options.maxContextTokens)
            reason = 'context';
        else if (st.turns >= this.options.maxTurns)
            reason = 'turns';
        else if (now - st.startedAt >= this.options.maxAgeMs)
            reason = 'age';
        return { due: reason !== null, reason };
    }

    /** 到线：进入「准备整理」阶段，防止重复派发。 */
    beginPrepare(chatId, sessionId, startedAt, reason, now = Date.now()) {
        const st = this.stateOf(chatId, sessionId, startedAt, now);
        if (st.phase !== 'idle')
            return false;
        st.phase = 'preparing';
        st.thresholdReason = reason;
        st.prepThisTurn = false;
        return true;
    }

    /** 整理回合完成：进入「正在换会话」。 */
    markResetting(chatId, sessionId) {
        const st = this.states.get(chatId);
        if (st === undefined || st.sessionId !== sessionId || st.phase !== 'preparing')
            return false;
        st.phase = 'resetting';
        return true;
    }

    /** 整理回合没有正常完成 / 换会话失败：回到 idle，等下一个 completed 回合重新判定。 */
    abortReset(chatId, sessionId) {
        const st = this.states.get(chatId);
        if (st === undefined || (sessionId !== undefined && st.sessionId !== sessionId))
            return;
        if (st.phase !== 'resetting' && st.phase !== 'preparing')
            return;
        st.phase = 'idle';
        st.prepThisTurn = false;
        st.thresholdReason = undefined;
    }

    forget(chatId) {
        this.states.delete(chatId);
    }
}

export function formatWan(tokens) {
    const wan = Math.max(0, tokens) / 10000;
    return (Math.round(wan * 10) / 10).toString();
}

export function formatHours(ms) {
    const hours = Math.max(0, ms) / 3600000;
    if (!Number.isFinite(hours))
        return '不限';
    return (Math.round(hours * 10) / 10).toString();
}

export function describeBudgetTrigger(reason) {
    switch (reason) {
        case 'context': return '上下文到线';
        case 'turns': return '聊的轮数到线';
        case 'age': return '这台会话开得太久';
        default: return '会话预算到线';
    }
}

/** 每回合注入 system prompt 的实时预算提示（模型有数，可以提前整理记忆 / 主动换会话）。 */
export function buildBudgetPrompt(snapshot) {
    const o = snapshot.options;
    if (o.enabled !== true)
        return '';
    const parts = [];
    if (Number.isFinite(o.maxContextTokens))
        parts.push('约 ' + formatWan(o.maxContextTokens) + ' 万 token');
    if (Number.isFinite(o.maxTurns))
        parts.push(o.maxTurns + ' 轮');
    if (Number.isFinite(o.maxAgeMs))
        parts.push(formatHours(o.maxAgeMs) + ' 小时');
    return [
        '【会话预算·内部提示】这段 QQ 会话的上下文现在约 ' + formatWan(snapshot.contextTokens) + ' 万 token，已聊 ' + snapshot.turns + ' 轮，开了 ' + formatHours(snapshot.ageMs) + ' 小时。',
        '到线（' + parts.join('，') + '，任一先到）系统会先给你一个整理回合，再自动换新会话；没到线你也可以先把要紧事记进长期记忆，再调用 qq_new_session 主动提前换。',
        '这些数字是内部预算，不用跟用户念。',
    ].join('\n');
}

/** 到线后派给模型的整理回合正文：先留记忆，再正常收尾；换会话由系统兜底完成。 */
export function buildAutoResetPrepPrompt(snapshot, reason) {
    const o = snapshot.options;
    const limit = Number.isFinite(o.maxContextTokens) ? '（阈值约 ' + formatWan(o.maxContextTokens) + ' 万 token / ' + (Number.isFinite(o.maxTurns) ? o.maxTurns + ' 轮' : '不限轮次') + ' / ' + (Number.isFinite(o.maxAgeMs) ? formatHours(o.maxAgeMs) + ' 小时' : '不限时长') + '）' : '';
    return [
        AUTO_RESET_PREP_MARKER,
        '【系统内部安排·不是用户发来的消息】这段 QQ 会话已经到自动换会话线：' + describeBudgetTrigger(reason) + limit + '，现在是上下文约 ' + formatWan(snapshot.contextTokens) + ' 万 token、已聊 ' + snapshot.turns + ' 轮、开了 ' + formatHours(snapshot.ageMs) + ' 小时。',
        '换之前先用这一回合把要紧的事留下一份，再换新会话：',
        '1. 把这段对话里值得长期记住的事写进长期记忆（用 memory.py add 或整理主题文件，简洁、不重复）：重要的约定、近况、对方真在意的事、还没做完的事。别照搬聊天全文。',
        '2. 确认答应过的事和没做完的事已经记下来，没有漏。',
        '3. 做完就收尾：可以自然跟用户说一句道别的话，也可以只回 [[不回]]。',
        '不要调用 qq_new_session——本回合结束后系统会自动换好新会话，旧聊天保留，定时任务会自动迁过去。不要跟用户提「上下文预算/阈值」这类内部数字，这个标记也不用复述。',
    ].join('\n');
}
