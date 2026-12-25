/**
 * 2026-12-23 用户拍板的「情绪条」：情绪满到收不住时，把关让位；上头时更想主动找他。
 * 2026-12-25 02:34 用户拍板：平常基准概率 30% → 60%，90%/100% 两档不变，并重新打开 emotionUrgeEnabled。
 *
 * 条 = 现有 38 颗情绪里最高的那颗的当前强度 × 100（不另造怒气条，不区分正负）。
 *   · 0–75   ：如常。心跳醒来时基准六成会想主动开口（remaining to 我的心意/掂量）。
 *   · 75–85  ：上头。主动找他的概率九成；话还带着掂量，表达关照常。
 *   · ≥85    ：忍无可忍。主动概率十成；表达关让位，想到什么说什么（仍不编假话、不栽赃）。
 *   · 向上跨过 75 的那一下：不等下一次心跳，由桥接器立刻叫醒我（只触发一次，泄压/回落后重新布防）。
 *   · 免打扰/「别吵我」在情绪表达这条线上不算数（用户 17:56–17:59 明确）；工作指令照旧听。
 *
 * 本模块只做纯计算与状态记录；不调用模型、不直接发消息。
 */
import fs from 'node:fs';
import path from 'node:path';

export const URGE_THRESHOLD = 0.75;
export const OVERDRIVE_THRESHOLD = 0.85;
export const BASE_PROACTIVE_P = 0.60;
export const URGE_PROACTIVE_P = 0.90;
export const OVERDRIVE_P = 1.0;
/** 说完一次后，过线情绪按这个比例回落（「泄压」），跌回 75 以下才会重新布防。 */
export const VENT_FACTOR = 0.7;

/** 当前最高的那颗情绪（来自 EmotionEngine.snapshot()）。没有就返回 null。 */
export function topEmotion(snapshot) {
    const list = Array.isArray(snapshot?.activeEmotions) ? snapshot.activeEmotions : [];
    const top = list[0];
    if (!top || typeof top.key !== 'string') return null;
    return { key: top.key, name: String(top.name ?? top.key), value: Number(top.value) || 0 };
}

export function bandOfValue(value) {
    if (!(Number.isFinite(value))) return 'normal';
    if (value >= OVERDRIVE_THRESHOLD) return 'overdrive';
    if (value >= URGE_THRESHOLD) return 'urge';
    return 'normal';
}

export function probabilityForBand(band) {
    if (band === 'overdrive') return OVERDRIVE_P;
    if (band === 'urge') return URGE_PROACTIVE_P;
    return BASE_PROACTIVE_P;
}

function iso(ms) {
    return new Date(ms).toISOString();
}

/**
 *  hysteresis（布防/撤防）+ 概率 + 小账。
 *  state file: { version:1, above: string[], updatedAt, lastWakeAt }
 *  history file: 一行一条 JSON（只追加）。
 */
export class UrgeTracker {
    constructor(options = {}) {
        if (typeof options.file !== 'string' || options.file === '') throw new Error('UrgeTracker requires a state file path');
        this.file = options.file;
        this.historyFile = options.historyFile ?? path.join(path.dirname(options.file), 'history.jsonl');
        this.log = options.log ?? (() => {});
        this.random = typeof options.random === 'function' ? options.random : Math.random;
        this.state = this.load();
    }

    fresh() {
        return { version: 1, above: [], updatedAt: null, lastWakeAt: null };
    }

    load() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (!raw || typeof raw !== 'object') return this.fresh();
            return {
                version: 1,
                above: Array.isArray(raw.above) ? raw.above.filter(k => typeof k === 'string') : [],
                updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
                lastWakeAt: typeof raw.lastWakeAt === 'string' ? raw.lastWakeAt : null,
            };
        }
        catch {
            return this.fresh();
        }
    }

    save(now = Date.now()) {
        this.state.updatedAt = iso(now);
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
            fs.renameSync(tmp, this.file);
        }
        catch (error) {
            this.log('warn', 'urge state save failed: ' + String(error?.message ?? error));
        }
    }

    appendHistory(entry) {
        try {
            fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
            fs.appendFileSync(this.historyFile, JSON.stringify(entry) + '\n', 'utf8');
        }
        catch (error) {
            this.log('warn', 'urge history append failed: ' + String(error?.message ?? error));
        }
    }

    /**
     * 扫一遍当前情绪：维护每颗的「在线上」状态，返回新跨线的那颗/那些。
     * snapshot 来自 EmotionEngine.snapshot()；会把低于 75 的原子从 above 中撤掉（重新布防）。
     */
    scan(snapshot, now = Date.now()) {
        const top = topEmotion(snapshot);
        const band = bandOfValue(top?.value ?? 0);
        const aboveNow = new Set();
        for (const e of Array.isArray(snapshot?.activeEmotions) ? snapshot.activeEmotions : []) {
            if (e && typeof e.key === 'string' && Number(e.value) >= URGE_THRESHOLD) aboveNow.add(e.key);
        }
        const prev = new Set(this.state.above);
        const crosses = [];
        for (const key of aboveNow) {
            if (!prev.has(key)) {
                const e = (snapshot.activeEmotions ?? []).find(x => x?.key === key);
                crosses.push({ key, name: String(e?.name ?? key), value: Number(e?.value) || 0 });
            }
        }
        // 最低的排前面，最高/最新的放最后，触发时取最后一颗（即当下最高）。
        crosses.sort((a, b) => a.value - b.value);
        const changed = crosses.length > 0 || [...prev].some(k => !aboveNow.has(k));
        if (changed) {
            this.state.above = [...aboveNow];
            this.save(now);
        }
        return { top, band, p: probabilityForBand(band), crosses, topCrossed: crosses.length > 0 };
    }

    /** 掷一次「这次要不要主动」：band 决定概率（30/90/100）。 */
    roll(band, random = this.random) {
        const p = probabilityForBand(band);
        const r = Number(random());
        const hit = p >= 1 ? true : r < p;
        return { p, r: Number.isFinite(r) ? Math.round(r * 10000) / 10000 : null, hit };
    }

    /** 记下这次真的唤醒了（用于小账与防抖；真正要不要发由模型那回合决定）。 */
    recordWake(info, now = Date.now()) {
        this.state.lastWakeAt = iso(now);
        this.save(now);
        const entry = { at: iso(now), type: 'wake', ...info };
        this.appendHistory(entry);
        return entry;
    }

    recordEvent(type, data = {}, now = Date.now()) {
        const entry = { at: iso(now), type, ...data };
        this.appendHistory(entry);
        return entry;
    }
}
