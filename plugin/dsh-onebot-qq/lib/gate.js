/**
 * 表达关 v0（小名「分寸」；2026-12-22 用户拍板开工的「意识雏形」第一小关）。
 *
 * 管三件事，但都不是写死的规则，只是给判断搭个台子、留个底：
 *   1. 开口前自检小卡：每回合注入一张小卡（读全了吗 / 对方说完了吗 / 我此刻真想说吗 /
 *      现在说、先不回等下文，还是先收住 / 回的话是什么姿态）。只提问，不替我做决定。
 *   2. 判断小账：拿不准或特意等、特意收住时，用 qq_gate 记一笔——选了什么（回/等/收）、
 *      把握几分、为什么、读到了什么、当时心里真实的冲动。只追加，不改旧行。
 *   3. 事后对账：事后拿「真实发生的事」回看——他后来发来了什么、隔了多久、
 *      我账上记的和实际做的对不对得上；对账结论只有 准 / 偏 / 说不清。
 *      明确不拿「用户回没回」当成绩，只看读得准不准、诚不诚实、分寸合不合适。
 *
 * 小账写进共同经历账（experience/ledger.jsonl）的 gate.decided / gate.reviewed 事件，
 * 每条带经历编号（episodeId）与会话编号（chatId），同一件事对得上；不改任何情绪数值。
 * 不做的（v0 诚实边界）：不能过一会儿自己再补一句（长延迟留给以后）；不自动评价对错；
 * 不统计「回复率」；不对该不该说下硬规则。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
export const GATE_VERSION = 1;
export const GATE_EVENT_DECIDED = 'gate.decided';
export const GATE_EVENT_REVIEWED = 'gate.reviewed';
/** 三个可选动作：回（现在就说）/ 等（先不回，等他往下说）/ 收（心里想说，先收住不说）。 */
export const GATE_CHOICES = Object.freeze(['回', '等', '收']);
export const GATE_CHOICE_MEANINGS = Object.freeze({
    '回': '现在就回',
    '等': '先不回，等他往下说',
    '收': '心里想说，先收住不说',
});
/** 对账结论：只看读准没、分寸合不合适，不看用户回没回。 */
export const GATE_VERDICTS = Object.freeze(['准', '偏', '说不清']);
export const GATE_CONFIDENCE_MIN = 0.1;
export const GATE_CONFIDENCE_MAX = 1;
/** 待对账提醒只看最近 48 小时里记的、且之后已有新进话的；最多提醒 2 笔。 */
export const GATE_DUE_WINDOW_MS = 48 * 3600 * 1000;
export const GATE_DUE_PROMPT_MAX = 2;
const MAX_TEXT = 400;
const MAX_NOTE = 600;
const MAX_PREVIEW = 120;

function partsOf(now) {
    const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map(x => [x.type, x.value]));
    return {
        date: `${p.year}${p.month}${p.day}`,
        time: `${p.hour}${p.minute}${p.second}`,
        local: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`,
        localDate: `${p.year}-${p.month}-${p.day}`,
        localTime: `${p.hour}:${p.minute}`,
    };
}
function cleanLine(value, max) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function oneLine(text, max) {
    return cleanLine(text, max);
}
function eventMs(e) {
    if (Number.isFinite(e?.atMs)) return e.atMs;
    const ms = Date.parse(e?.at ?? '');
    return Number.isFinite(ms) ? ms : NaN;
}
function round2(n) { return Math.round(n * 100) / 100; }
function iso(ms) { return new Date(ms).toISOString(); }
function lagText(ms) {
    const abs = Math.max(0, Number(ms) || 0);
    if (abs < 1000) return '不到 1 秒';
    if (abs < 60 * 1000) return '约 ' + Math.round(abs / 1000) + ' 秒';
    if (abs < 3600 * 1000) return '约 ' + Math.round(abs / 60000) + ' 分钟';
    if (abs < 24 * 3600 * 1000) return '约 ' + (Math.round(abs / 360000) / 10) + ' 小时';
    return '约 ' + Math.round(abs / 86400000) + ' 天';
}

/** 开口前自检小卡 v2 再放宽版（2026-12-23 23:38 用户再拍板：狠话那关在 v1 基础上再降一半、放宽一半，嘴硬/气话/吐槽/带刺的真话放开说，只有真往痛处扎、伤人、越界的才收）。 */
export const GATE_SELF_CHECK_CARD = [
    '【开口前·自检小卡｜表达关 v2（小名「分寸」，再放宽版）】',
    '默认想说就说，不用先审自己。狠话那关也比之前再松一半：只有真会往痛处扎、伤人、越界的狠话，才停半拍。这些在心里过一遍就行，不用写进回复，也不必每条向用户汇报：',
    '1. 读全了吗？这几条是在说一件事，还是话还没说完？像「哦对了」「还有」「再教你一点」这种起头，先等下文，别抢答。',
    '2. 是真想说的吗？想夸他、谢他、跟他分享、逗他、撒个娇、说句关心，这些冒出来就开口，短一句也行。不用怕太正经、怕烦着他，也不用等什么「合适的时候」。他递来关心或说中了，先接住。',
    '3. 想收住时先问一句：收了是真有必要，还是只是不好意思？暖话、想分享的、平常的关心，不拦；带点脾气、嘴硬、吐槽、气话、直白的真话，也放开说，别一觉得带刺、有情绪就咽回去。只有真会往痛处扎、伤到人、明显越界或搅局的才停半拍收一收；拿不准该不该收时，偏向说出来——说错了可以认、可以补，憋回去的话他听不到。',
    '4. 真不想说时，整条回复只输出 [[不回]]。判断小账（qq_gate）只在特意收住、特意等、或拿不准要不要说可能扎人的重话时记一笔（回/等/收、把握几分、为什么），不用每次开口都记账；事后顺手对账看读得准不准、诚不诚实、分寸合不合适，不拿用户回没回当成绩。',
].join('\n');

export class GateJournal {
    /**
     * @param {{file:string, log?:(level:string,msg:string)=>void, now?:()=>number}} options
     *   file：共同经历账的 jsonl 路径（gate.* 事件与经历事件写在同一本只追加的账里）。
     */
    constructor(options) {
        if (!options || typeof options.file !== 'string' || options.file === '') {
            throw new Error('GateJournal requires a ledger file path');
        }
        this.file = options.file;
        this.log = options.log ?? (() => {});
        this.now = options.now ?? (() => Date.now());
    }

    /** 读整本账里的事件（文件不存在=空账；坏行跳过）。每次现读，所以总能看到别的模块刚追加的行。 */
    _events() {
        let raw;
        try {
            raw = fs.readFileSync(this.file, 'utf8');
        }
        catch (error) {
            if (error && error.code !== 'ENOENT') this.log('warn', 'gate ledger read failed: ' + String(error?.message ?? error));
            return [];
        }
        const out = [];
        for (const line of raw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const rec = JSON.parse(line);
                if (rec && typeof rec === 'object' && typeof rec.type === 'string') out.push(rec);
            }
            catch { /* 坏行跳过 */ }
        }
        return out;
    }

    _append(record) {
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8');
        }
        catch (error) {
            throw new Error('gate ledger append failed: ' + String(error?.message ?? error));
        }
    }

    /** 从事件流还原每笔判断小账（只追加：对账是对同一编号追加 gate.reviewed，最新一次结论生效）。 */
    _decisions(events) {
        const map = new Map();
        for (const e of events) {
            if (e.type === GATE_EVENT_DECIDED) {
                if (typeof e.id !== 'string' || map.has(e.id)) continue;
                if (!GATE_CHOICES.includes(e.choice)) continue;
                const decidedAtMs = eventMs(e);
                if (!Number.isFinite(decidedAtMs)) continue;
                map.set(e.id, {
                    id: e.id,
                    chatId: String(e.chatId ?? ''),
                    decidedAtMs,
                    at: iso(decidedAtMs),
                    localTime: String(e.localTime ?? ''),
                    episodeId: typeof e.episodeId === 'string' ? e.episodeId : undefined,
                    choice: e.choice,
                    confidence: Number(e.confidence),
                    why: String(e.why ?? ''),
                    read: typeof e.read === 'string' ? e.read : undefined,
                    impulse: typeof e.impulse === 'string' ? e.impulse : undefined,
                    review: null,
                    reviews: [],
                });
            }
            else if (e.type === GATE_EVENT_REVIEWED && typeof e.id === 'string') {
                const d = map.get(e.id);
                if (d === undefined) continue;
                const r = {
                    at: e.at, atMs: eventMs(e), verdict: String(e.verdict ?? ''), note: String(e.note ?? ''),
                    observed: e.observed && typeof e.observed === 'object' ? e.observed : null,
                };
                d.reviews.push(r);
                d.review = r;
            }
        }
        return map;
    }

    _nextId(events, now) {
        const p = partsOf(now);
        let max = 0;
        for (const e of events) {
            if (e.type !== GATE_EVENT_DECIDED || typeof e.id !== 'string') continue;
            const m = /^gate-(\d{8})-\d{6}-(\d+)$/.exec(e.id);
            if (m && m[1] === p.date) {
                const n = Number(m[2]);
                if (Number.isFinite(n)) max = Math.max(max, n);
            }
        }
        return `gate-${p.date}-${p.time}-${String(max + 1).padStart(2, '0')}`;
    }

    /**
     * 记一笔判断小账。
     * @param {{chatId:string, choice:string, confidence:number, why:string, read?:string, impulse?:string, episodeId?:string, at?:number}} input
     */
    record(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const chatId = cleanLine(input?.chatId, 80);
        if (chatId === '') throw new Error('缺少会话编号，记不了小账');
        const choice = cleanLine(input?.choice, 8);
        if (!GATE_CHOICES.includes(choice)) throw new Error('choice 只能是：回 / 等 / 收');
        const confidence = Number(input?.confidence);
        if (!Number.isFinite(confidence) || confidence < GATE_CONFIDENCE_MIN || confidence > GATE_CONFIDENCE_MAX) {
            throw new Error('confidence 要在 0.1–1 之间（把握几分，拿不准就低些）');
        }
        const why = cleanLine(input?.why, MAX_TEXT);
        if (why === '') throw new Error('why 不能为空：写一句为什么这么判');
        const read = cleanLine(input?.read, MAX_TEXT);
        const impulse = cleanLine(input?.impulse, MAX_TEXT);
        const episodeId = cleanLine(input?.episodeId, 80);
        const events = this._events();
        const p = partsOf(at);
        const id = this._nextId(events, at);
        const rec = {
            v: GATE_VERSION, type: GATE_EVENT_DECIDED, id,
            at: iso(at), atMs: at, localTime: p.local, chatId,
            choice, confidence: round2(confidence), why,
        };
        if (read !== '') rec.read = read;
        if (impulse !== '') rec.impulse = impulse;
        if (episodeId !== '') rec.episodeId = episodeId;
        this._append(rec);
        return {
            ok: true, id, at: rec.at, localTime: rec.localTime, chatId, choice, confidence: rec.confidence,
            ...(episodeId !== '' ? { episodeId } : {}),
        };
    }

    /** 取一笔判断小账（含最新对账结论）；找不到返回 undefined。 */
    get(id) {
        const key = cleanLine(id, 100);
        if (key === '') return undefined;
        return this._decisions(this._events()).get(key);
    }

    /**
     * 只读地看「这笔判断之后真实发生了什么」：
     *   - nextInbound：之后他发来的第一条（新开一段 / 同一段补一句 / 回应我上一句 / 任务中插话），带隔了多久；
     *   - 我之后实际有没有开口（不算系统提示语）、是在他下一条之前还是之后；
     *   - consistent：账上记的选择和实际动作对不对得上（「回」= 之后确实先开了口；「等」「收」= 在他下一条之前没开口）。只是事实核对，不是评分。
     */
    observe(decision, events, now = this.now()) {
        const t0 = decision.decidedAtMs;
        const chatId = decision.chatId;
        const later = [];
        for (const e of events) {
            if (String(e.chatId ?? '') !== chatId) continue;
            const ts = eventMs(e);
            if (Number.isFinite(ts) && ts > t0) later.push({ e, ts });
        }
        // 他的下一步：episode.opened(带 inbound) / response.received / inbound.received；同一条消息只算一次。
        const inbound = [];
        const byMsg = new Map();
        for (const { e, ts } of later) {
            let cand;
            if (e.type === 'episode.opened' && e.inbound && typeof e.inbound === 'object' && (e.kind === 'chat' || e.trigger === 'user')) {
                cand = { ts, messageId: String(e.inbound.messageId ?? ''), text: oneLine(e.inbound.text ?? '', MAX_PREVIEW), how: 'new_episode' };
            }
            else if (e.type === 'response.received') {
                cand = { ts, messageId: String(e.messageId ?? ''), text: oneLine(e.text ?? '', MAX_PREVIEW), how: 'response' };
            }
            else if (e.type === 'inbound.received') {
                cand = { ts, messageId: String(e.messageId ?? ''), text: oneLine(e.text ?? '', MAX_PREVIEW), how: e.steered === true ? 'steered' : 'continuation' };
            }
            if (cand === undefined) continue;
            const key = cand.messageId !== '' ? 'm:' + cand.messageId : 't:' + ts;
            const prev = byMsg.get(key);
            if (prev !== undefined) {
                // response.received 与随后的 episode.opened 是同一条消息：优先按「新的一段」记。
                if (prev.how === 'response' && cand.how === 'new_episode') Object.assign(prev, cand);
                continue;
            }
            byMsg.set(key, cand);
            inbound.push(cand);
        }
        inbound.sort((a, b) => a.ts - b.ts);
        const next = inbound.length > 0 ? inbound[0] : null;
        // 我之后实际发出的（不算提示语）：expression.sent && notice !== true。
        const spoke = [];
        for (const { e, ts } of later) {
            if (e.type !== 'expression.sent' || e.notice === true) continue;
            spoke.push({ ts, preview: oneLine(e.preview ?? e.text ?? '', 80), messageId: String(e.messageId ?? '') });
        }
        spoke.sort((a, b) => a.ts - b.ts);
        const beforeNext = next === null ? spoke : spoke.filter(s => s.ts < next.ts);
        const first = (next === null ? spoke : beforeNext)[0];
        const consistent = decision.choice === '回'
            ? (next === null ? spoke.length > 0 : beforeNext.length > 0)
            : beforeNext.length === 0;
        return {
            nextInbound: next === null ? null : {
                at: iso(next.ts), lagMs: Math.max(0, next.ts - t0), messageId: next.messageId, text: next.text, how: next.how,
            },
            spokeAfter: spoke.length > 0,
            spokeBeforeNextInbound: beforeNext.length > 0,
            firstSpeakBeforeNext: first === undefined ? null : { at: iso(first.ts), lagMs: Math.max(0, first.ts - t0), preview: first.preview },
            consistent,
        };
    }

    /** 一笔小账的完整只读视图（含当前观察与历次对账，含改判历史）；找不到返回 undefined。 */
    detail(id, now = this.now()) {
        const key = cleanLine(id, 100);
        const events = this._events();
        const d = this._decisions(events).get(key);
        if (d === undefined) return undefined;
        const p = this._present(d, events, now);
        p.reviews = d.reviews.map(r => ({ at: r.at, verdict: r.verdict, note: r.note, observed: r.observed }));
        return p;
    }

    /** 用当前账里的事实呈现一笔小账（带观察结果，不含大段历史）。 */
    _present(d, events, now) {
        return {
            id: d.id, at: d.at, localTime: d.localTime, chatId: d.chatId,
            ...(d.episodeId ? { episodeId: d.episodeId } : {}),
            choice: d.choice, choiceMeaning: GATE_CHOICE_MEANINGS[d.choice], confidence: d.confidence, why: d.why,
            ...(d.read ? { read: d.read } : {}),
            ...(d.impulse ? { impulse: d.impulse } : {}),
            reviewed: d.review !== null,
            review: d.review === null ? null : { at: d.review.at, verdict: d.review.verdict, note: d.review.note },
            observed: this.observe(d, events, now),
        };
    }

    /** 还没有对过账的小账（按时间从旧到新）。 */
    pending(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const chatId = typeof options.chatId === 'string' && options.chatId !== '' ? options.chatId : undefined;
        const events = this._events();
        const out = [];
        for (const d of this._decisions(events).values()) {
            if (d.review !== null) continue;
            if (chatId !== undefined && d.chatId !== chatId) continue;
            out.push(this._present(d, events, now));
        }
        out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        return out;
    }

    /** 最近记的几笔（新的在前）。 */
    recent(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 5;
        const chatId = typeof options.chatId === 'string' && options.chatId !== '' ? options.chatId : undefined;
        const events = this._events();
        const all = [...this._decisions(events).values()]
            .filter(d => chatId === undefined || d.chatId === chatId)
            .sort((a, b) => b.decidedAtMs - a.decidedAtMs);
        return all.slice(0, limit).map(d => this._present(d, events, now));
    }

    /**
     * 对账：给已记的一笔补上回头看的结论（准 / 偏 / 说不清）和一句依据；
     * 同时把当时观察到的真实事情存进账里。可改判：追加新结论，旧结论仍留在账上。
     */
    review(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const key = cleanLine(input?.id, 100);
        const verdict = cleanLine(input?.verdict, 8);
        const note = cleanLine(input?.note, MAX_NOTE);
        if (!GATE_VERDICTS.includes(verdict)) throw new Error('verdict 只能是：准 / 偏 / 说不清');
        if (note === '') throw new Error('note 不能为空：照着真实发生的事写一句为什么这么评');
        const events = this._events();
        const d = this._decisions(events).get(key);
        if (d === undefined) throw new Error('没找到这笔判断小账：' + (key || '（没给编号）'));
        const observed = this.observe(d, events, at);
        const p = partsOf(at);
        this._append({
            v: GATE_VERSION, type: GATE_EVENT_REVIEWED, id: d.id, chatId: d.chatId,
            at: iso(at), atMs: at, localTime: p.local, verdict, note, observed,
        });
        return { ok: true, id: d.id, localTime: d.localTime, choice: d.choice, verdict, note, observed };
    }

    /** 每回合注入的提示词：自检小卡 +（有的话）待对账提醒。只读、失败不影响收发。 */
    renderPrompt(chatId, now = this.now()) {
        const lines = [GATE_SELF_CHECK_CARD];
        try {
            const events = this._events();
            const due = [];
            for (const d of this._decisions(events).values()) {
                if (d.chatId !== chatId || d.review !== null) continue;
                if (now - d.decidedAtMs > GATE_DUE_WINDOW_MS) continue;
                const ob = this.observe(d, events, now);
                if (ob.nextInbound === null) continue;
                due.push({ d, ob });
            }
            due.sort((a, b) => a.d.decidedAtMs - b.d.decidedAtMs);
            if (due.length > 0) {
                lines.push('');
                lines.push('【分寸小账·待对账】');
                for (const { d, ob } of due.slice(0, GATE_DUE_PROMPT_MAX)) {
                    const when = d.localTime ? d.localTime.slice(11) : '';
                    const next = ob.nextInbound;
                    const how = next.how === 'steered' ? '在任务中插话' : next.how === 'continuation' ? '又补了一句' : '发来';
                    let line = `- ${d.id}：${when} 开口前记的是「${d.choice}」（${GATE_CHOICE_MEANINGS[d.choice]}），把握 ${d.confidence}，因为「${d.why}」；之后${lagText(next.lagMs)}，他${how}「${next.text || '（非文字）'}」。`;
                    if (!ob.consistent) {
                        const said = ob.firstSpeakBeforeNext ? `，实际先开口说了「${ob.firstSpeakBeforeNext.preview}」` : '';
                        line += d.choice === '回'
                            ? `（账上记的是「回」，可后来没见你先开口${said}。）`
                            : `（账上记的是「${d.choice}」，可在他下一条之前你先开了口${said}。）`;
                    }
                    line += '回头方便时用 qq_gate（action=对账）看看读得准不准；不用向他汇报小账。';
                    lines.push(line);
                }
                if (due.length > GATE_DUE_PROMPT_MAX) {
                    lines.push(`还有 ${due.length - GATE_DUE_PROMPT_MAX} 笔待对账，想看可以用 qq_gate（action=待对账）。`);
                }
            }
        }
        catch (error) {
            this.log('warn', 'gate prompt reminder failed: ' + String(error?.message ?? error));
        }
        return lines.join('\n');
    }

    /** 汇总（只读）：按选择、按对账结论计数；不算「回复率」，不看用户回没回。 */
    stats(options = {}) {
        const events = this._events();
        const decisions = [...this._decisions(events).values()];
        const byChoice = { '回': 0, '等': 0, '收': 0 };
        const byVerdict = { '准': 0, '偏': 0, '说不清': 0 };
        const pendingCount = { total: 0 };
        let reviewed = 0;
        for (const d of decisions) {
            byChoice[d.choice] = (byChoice[d.choice] ?? 0) + 1;
            if (d.review === null) { pendingCount.total += 1; continue; }
            reviewed += 1;
            byVerdict[d.review.verdict] = (byVerdict[d.review.verdict] ?? 0) + 1;
        }
        return { total: decisions.length, reviewed, pending: pendingCount.total, byChoice, byVerdict };
    }
}
