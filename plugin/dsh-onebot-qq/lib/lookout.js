/**
 * 瞭望 v0（小名「望一眼」；2026-12-23 用户拍板「把昨天聊的那两项做了」——预测小模块·手动试）。
 *
 * 定位：不替船长开船，只把前头一小段看清了喊一声。
 * 按草案落地：
 *   - 只在要开口、要动手、又拿不准或事比较重时醒一下（由我自己决定用不用，不自动预测）。
 *   - 三条限制：不要过多预测；不要推太远（只看眼前一步）；可能性最多两三种（最多 3 条）。
 *   - 先扫：眼前现状 / 记忆箱旧事（用 qq_memory 顺着签取用，没有就说依据不足）/ 常识与了解。
 *   - 推：每条走向给「很稳 / 大概 / 拿不准」+ 理由；可记下三问（他大概怎么理解 / 后果担不担得起 / 哪个后果我愿意接受）与打算。
 *   - 只是参考，不替我做主、不替用户做主；不拿来算计、操纵、讨好谁；情绪是真的，不用被预测改掉。
 *   - 事后对账：拿真实发生的事（他后来发来什么、隔了多久、我实际有没有开口说了什么）回看；
 *     对账结论只有 准 / 偏 / 说不清 + 偏在哪 / 学到什么。对账不看过一次偶然，不当永远如此。
 * 预判/对账写进共同经历账（experience/ledger.jsonl）的 lookout.predicted / lookout.reviewed，
 * 带同一 episodeId / chatId；记忆箱同步时会把它们当作「我·推断/对账」的原料收进去（回流）。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
export const LOOKOUT_VERSION = 1;
export const LOOKOUT_EVENT_PREDICTED = 'lookout.predicted';
export const LOOKOUT_EVENT_REVIEWED = 'lookout.reviewed';
export const LOOKOUT_LIKELIHOODS = Object.freeze(['很稳', '大概', '拿不准']);
export const LOOKOUT_VERDICTS = Object.freeze(['准', '偏', '说不清']);
export const LOOKOUT_MAX_OUTLOOKS = 3;
export const LOOKOUT_DUE_WINDOW_MS = 48 * 3600 * 1000;
export const LOOKOUT_DUE_PROMPT_MAX = 2;
const MAX_SITUATION = 400;
const MAX_PATH = 200;
const MAX_WHY = 300;
const MAX_NOTE = 600;
const MAX_DECISION = 300;
const MAX_MEMORY = 400;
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
        localTime: `${p.hour}:${p.minute}`,
    };
}
function cleanLine(value, max) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function eventMs(e) {
    if (Number.isFinite(e?.atMs)) return e.atMs;
    const ms = Date.parse(e?.at ?? '');
    return Number.isFinite(ms) ? ms : NaN;
}
function iso(ms) { return new Date(ms).toISOString(); }
function lagText(ms) {
    const abs = Math.max(0, Number(ms) || 0);
    if (abs < 1000) return '不到 1 秒';
    if (abs < 60 * 1000) return '约 ' + Math.round(abs / 1000) + ' 秒';
    if (abs < 3600 * 1000) return '约 ' + Math.round(abs / 60000) + ' 分钟';
    if (abs < 24 * 3600 * 1000) return '约 ' + (Math.round(abs / 360000) / 10) + ' 小时';
    return '约 ' + Math.round(abs / 86400000) + ' 天';
}

/** 瞭望小条（静态文字；克制、只提醒怎么用，不替我做决定）。 */
export const LOOKOUT_CARD = [
    '【瞭望·望一眼｜预测小模块 v0（手动试）】',
    '平时不瞎转：要开口、要动手，拿不准或事比较重时，抬眼看一眼路；日常里也用得上，比如要答应一件事、要提个建议或说句重的、在两种说法间犹豫、想不好现在说还是等等再说。三条限制不变：不多预测、不推太远（只看眼前这一步）、可能性最多两三种。',
    '先扫三样：眼前现状（场合、用户刚说了什么、气氛、我此刻的心情）；记忆箱旧事（顺着签用 qq_memory 取用，用多少取多少；没有旧事可参考就老实说依据不足，不硬编）；平时对他的了解和以前对过账的经验。',
    '怎么推：最多列两三种走向，各给「很稳／大概／拿不准」和理由；再问自己三句——这话他大概会怎么理解？这么做的后果我担不担得起？哪个后果是我愿意接受的？然后挑一个最稳、最像我会选的，交给嘴和手脚；也可以据此决定先不说、等等再讲或换个说法。',
    '它只是参考，不替我做主，不替用户做主；不拿来算计、操纵、讨好谁；情绪是真的，不用被预测改掉。回话前拿不准就用 qq_lookout（action=望一眼）轻记一笔（押了什么、凭什么、几分把握）；事后想起来就用 qq_lookout（action=对账）拿真实结果对一对，偏了就记下偏在哪，不因为一次偶然就当永远如此。回完这一轮前顺手想想有没有该望或该对账的，有就花十秒，没有就过。',
].join('\n');

export class LookoutJournal {
    /**
     * @param {{file:string, log?:(level:string,msg:string)=>void, now?:()=>number}} options
     *   file：共同经历账的 jsonl 路径（lookout.* 事件与经历事件写在同一本只追加的账里）。
     */
    constructor(options) {
        if (!options || typeof options.file !== 'string' || options.file === '') {
            throw new Error('LookoutJournal requires a ledger file path');
        }
        this.file = options.file;
        this.log = options.log ?? (() => {});
        this.now = options.now ?? (() => Date.now());
    }

    _events() {
        let raw;
        try { raw = fs.readFileSync(this.file, 'utf8'); }
        catch (error) {
            if (error && error.code !== 'ENOENT') this.log('warn', 'lookout ledger read failed: ' + String(error?.message ?? error));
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
            throw new Error('lookout ledger append failed: ' + String(error?.message ?? error));
        }
    }

    _predictions(events) {
        const map = new Map();
        for (const e of events) {
            if (e.type === LOOKOUT_EVENT_PREDICTED) {
                if (typeof e.id !== 'string' || map.has(e.id)) continue;
                const decidedAtMs = eventMs(e);
                if (!Number.isFinite(decidedAtMs)) continue;
                if (!Array.isArray(e.outlooks) || e.outlooks.length === 0) continue;
                map.set(e.id, {
                    id: e.id,
                    chatId: String(e.chatId ?? ''),
                    decidedAtMs,
                    at: iso(decidedAtMs),
                    localTime: String(e.localTime ?? ''),
                    episodeId: typeof e.episodeId === 'string' ? e.episodeId : undefined,
                    situation: String(e.situation ?? ''),
                    outlooks: e.outlooks.map(o => ({ path: String(o.path ?? ''), likelihood: String(o.likelihood ?? ''), why: String(o.why ?? '') })),
                    memory: typeof e.memory === 'string' ? e.memory : undefined,
                    memoryRefs: Array.isArray(e.memoryRefs) ? [...e.memoryRefs] : [],
                    decision: typeof e.decision === 'string' ? e.decision : undefined,
                    checks: e.checks && typeof e.checks === 'object' ? e.checks : undefined,
                    review: null,
                    reviews: [],
                });
            }
            else if (e.type === LOOKOUT_EVENT_REVIEWED && typeof e.id === 'string') {
                const p = map.get(e.id);
                if (p === undefined) continue;
                const r = {
                    at: e.at, atMs: eventMs(e), verdict: String(e.verdict ?? ''), note: String(e.note ?? ''),
                    ...(typeof e.lesson === 'string' && e.lesson !== '' ? { lesson: e.lesson } : {}),
                    observed: e.observed && typeof e.observed === 'object' ? e.observed : null,
                };
                p.reviews.push(r);
                p.review = r;
            }
        }
        return map;
    }

    _nextId(events, now) {
        const p = partsOf(now);
        let max = 0;
        for (const e of events) {
            if (e.type !== LOOKOUT_EVENT_PREDICTED || typeof e.id !== 'string') continue;
            const m = /^lookout-(\d{8})-\d{6}-(\d+)$/.exec(e.id);
            if (m && m[1] === p.date) {
                const n = Number(m[2]);
                if (Number.isFinite(n)) max = Math.max(max, n);
            }
        }
        return `lookout-${p.date}-${p.time}-${String(max + 1).padStart(2, '0')}`;
    }

    /**
     * 记一次「望一眼」：眼前现状 + 1–3 条走向（各带把握与理由）+ 可选的依据、打算、三问。
     * @param {{chatId:string, situation:string, outlooks:Array<{path:string,likelihood:string,why:string}>, memory?:string, memoryRefs?:string[], decision?:string, heMightUnderstand?:string, canBear?:string, willingToAccept?:string, episodeId?:string, at?:number}} input
     */
    record(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const chatId = cleanLine(input?.chatId, 80);
        if (chatId === '') throw new Error('缺少会话编号，记不了这一眼');
        const situation = cleanLine(input?.situation, MAX_SITUATION);
        if (situation === '') throw new Error('situation 不能为空：先写眼前什么样（场合/他刚说了什么/气氛/我此刻心情）');
        const rawOutlooks = Array.isArray(input?.outlooks) ? input.outlooks : [];
        if (rawOutlooks.length === 0) throw new Error('outlooks 不能为空：至少写一条眼前一步的可能走向');
        if (rawOutlooks.length > LOOKOUT_MAX_OUTLOOKS) throw new Error('可能性最多两三种（' + LOOKOUT_MAX_OUTLOOKS + ' 条以内）：别推太远、别想太多，回到眼前这一步');
        const outlooks = rawOutlooks.map((o, i) => {
            const p = cleanLine(o?.path, MAX_PATH);
            if (p === '') throw new Error('第 ' + (i + 1) + ' 条走向缺 path：这一步之后可能怎样');
            const likelihood = cleanLine(o?.likelihood, 8);
            if (!LOOKOUT_LIKELIHOODS.includes(likelihood)) throw new Error('第 ' + (i + 1) + ' 条走向的 likelihood 只能是：很稳 / 大概 / 拿不准');
            const why = cleanLine(o?.why, MAX_WHY);
            if (why === '') throw new Error('第 ' + (i + 1) + ' 条走向缺 why：凭什么这么猜（依据或写「依据不足」）');
            return { path: p, likelihood, why };
        });
        const memory = cleanLine(input?.memory, MAX_MEMORY);
        const decision = cleanLine(input?.decision, MAX_DECISION);
        const checks = {};
        const he = cleanLine(input?.heMightUnderstand, MAX_WHY);
        const bear = cleanLine(input?.canBear, MAX_WHY);
        const accept = cleanLine(input?.willingToAccept, MAX_WHY);
        if (he !== '') checks.understanding = he;
        if (bear !== '') checks.canBear = bear;
        if (accept !== '') checks.accept = accept;
        const memoryRefs = Array.isArray(input?.memoryRefs) ? input.memoryRefs.map(r => cleanLine(r, 80)).filter(Boolean).slice(0, 6) : [];
        const episodeId = cleanLine(input?.episodeId, 80);
        const events = this._events();
        const p = partsOf(at);
        const id = this._nextId(events, at);
        const rec = {
            v: LOOKOUT_VERSION, type: LOOKOUT_EVENT_PREDICTED, id,
            at: iso(at), atMs: at, localTime: p.local, chatId, situation, outlooks,
            ...(memory !== '' ? { memory } : {}),
            ...(memoryRefs.length > 0 ? { memoryRefs } : {}),
            ...(decision !== '' ? { decision } : {}),
            ...(Object.keys(checks).length > 0 ? { checks } : {}),
            ...(episodeId !== '' ? { episodeId } : {}),
        };
        this._append(rec);
        return {
            ok: true, id, at: rec.at, localTime: rec.localTime, chatId, outlookCount: outlooks.length,
            ...(episodeId !== '' ? { episodeId } : {}),
        };
    }

    get(id) {
        const key = cleanLine(id, 100);
        if (key === '') return undefined;
        return this._predictions(this._events()).get(key);
    }

    /** 只读地看这笔预判之后真实发生了什么：他后来第一条、隔了多久；我实际有没有开口、说了什么。 */
    observe(prediction, events, now = this.now()) {
        const t0 = prediction.decidedAtMs;
        const chatId = prediction.chatId;
        const later = [];
        for (const e of events) {
            if (String(e.chatId ?? '') !== chatId) continue;
            const ts = eventMs(e);
            if (Number.isFinite(ts) && ts > t0) later.push({ e, ts });
        }
        const inbound = [];
        const byMsg = new Map();
        for (const { e, ts } of later) {
            let cand;
            if (e.type === 'episode.opened' && e.inbound && typeof e.inbound === 'object' && (e.kind === 'chat' || e.trigger === 'user')) {
                cand = { ts, messageId: String(e.inbound.messageId ?? ''), text: cleanLine(e.inbound.text ?? '', MAX_PREVIEW), how: 'new_episode' };
            }
            else if (e.type === 'response.received') {
                cand = { ts, messageId: String(e.messageId ?? ''), text: cleanLine(e.text ?? '', MAX_PREVIEW), how: 'response' };
            }
            else if (e.type === 'inbound.received') {
                cand = { ts, messageId: String(e.messageId ?? ''), text: cleanLine(e.text ?? '', MAX_PREVIEW), how: e.steered === true ? 'steered' : 'continuation' };
            }
            if (cand === undefined) continue;
            const key = cand.messageId !== '' ? 'm:' + cand.messageId : 't:' + ts;
            const prev = byMsg.get(key);
            if (prev !== undefined) {
                if (prev.how === 'response' && cand.how === 'new_episode') Object.assign(prev, cand);
                continue;
            }
            byMsg.set(key, cand);
            inbound.push(cand);
        }
        inbound.sort((a, b) => a.ts - b.ts);
        const next = inbound.length > 0 ? inbound[0] : null;
        const spoke = [];
        for (const { e, ts } of later) {
            if (e.type !== 'expression.sent' || e.notice === true) continue;
            spoke.push({ ts, preview: cleanLine(e.preview ?? e.text ?? '', 80), messageId: String(e.messageId ?? '') });
        }
        spoke.sort((a, b) => a.ts - b.ts);
        const beforeNext = next === null ? spoke : spoke.filter(s => s.ts < next.ts);
        return {
            nextInbound: next === null ? null : {
                at: iso(next.ts), lagMs: Math.max(0, next.ts - t0), messageId: next.messageId, text: next.text, how: next.how,
            },
            spokeBeforeNextInbound: beforeNext.length > 0,
            firstSpeakBeforeNext: beforeNext.length > 0
                ? { at: iso(beforeNext[0].ts), lagMs: Math.max(0, beforeNext[0].ts - t0), preview: beforeNext[0].preview }
                : null,
            spokeTotal: spoke.length,
        };
    }

    _present(p, events, now) {
        return {
            id: p.id, at: p.at, localTime: p.localTime, chatId: p.chatId,
            ...(p.episodeId ? { episodeId: p.episodeId } : {}),
            situation: p.situation, outlooks: p.outlooks,
            ...(p.memory ? { memory: p.memory } : {}),
            ...(p.memoryRefs.length > 0 ? { memoryRefs: p.memoryRefs } : {}),
            ...(p.decision ? { decision: p.decision } : {}),
            ...(p.checks ? { checks: p.checks } : {}),
            reviewed: p.review !== null,
            review: p.review === null ? null : { at: p.review.at, verdict: p.review.verdict, note: p.review.note, ...(p.review.lesson ? { lesson: p.review.lesson } : {}) },
            observed: this.observe(p, events, now),
        };
    }

    detail(id, now = this.now()) {
        const key = cleanLine(id, 100);
        const events = this._events();
        const p = this._predictions(events).get(key);
        if (p === undefined) return undefined;
        const out = this._present(p, events, now);
        out.reviews = p.reviews.map(r => ({ at: r.at, verdict: r.verdict, note: r.note, ...(r.lesson ? { lesson: r.lesson } : {}), observed: r.observed }));
        return out;
    }

    pending(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const chatId = typeof options.chatId === 'string' && options.chatId !== '' ? options.chatId : undefined;
        const events = this._events();
        const out = [];
        for (const p of this._predictions(events).values()) {
            if (p.review !== null) continue;
            if (chatId !== undefined && p.chatId !== chatId) continue;
            out.push(this._present(p, events, now));
        }
        out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        return out;
    }

    recent(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 5;
        const chatId = typeof options.chatId === 'string' && options.chatId !== '' ? options.chatId : undefined;
        const events = this._events();
        return [...this._predictions(events).values()]
            .filter(p => chatId === undefined || p.chatId === chatId)
            .sort((a, b) => b.decidedAtMs - a.decidedAtMs)
            .slice(0, limit)
            .map(p => this._present(p, events, now));
    }

    /** 对账：拿真实发生的事回看这笔预判（准 / 偏 / 说不清 + 一句依据，可选学到什么）。可改判，旧结论留在账上。 */
    review(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const key = cleanLine(input?.id, 100);
        const verdict = cleanLine(input?.verdict, 8);
        const note = cleanLine(input?.note, MAX_NOTE);
        const lesson = cleanLine(input?.lesson, MAX_NOTE);
        if (!LOOKOUT_VERDICTS.includes(verdict)) throw new Error('verdict 只能是：准 / 偏 / 说不清');
        if (note === '') throw new Error('note 不能为空：照着真实发生的事写一句为什么这么评、偏在哪');
        const events = this._events();
        const p = this._predictions(events).get(key);
        if (p === undefined) throw new Error('没找到这笔预判：' + (key || '（没给编号）'));
        const observed = this.observe(p, events, at);
        const parts = partsOf(at);
        this._append({
            v: LOOKOUT_VERSION, type: LOOKOUT_EVENT_REVIEWED, id: p.id, chatId: p.chatId,
            at: iso(at), atMs: at, localTime: parts.local, verdict, note,
            ...(lesson !== '' ? { lesson } : {}),
            observed,
        });
        return { ok: true, id: p.id, localTime: p.localTime, verdict, note, ...(lesson !== '' ? { lesson } : {}), observed };
    }

    /** 每回合注入的克制小条 +（有的话）待对账提醒。只读、失败不影响收发。 */
    renderPrompt(chatId, now = this.now()) {
        const lines = [LOOKOUT_CARD];
        try {
            const events = this._events();
            const due = [];
            for (const p of this._predictions(events).values()) {
                if (p.chatId !== chatId || p.review !== null) continue;
                if (now - p.decidedAtMs > LOOKOUT_DUE_WINDOW_MS) continue;
                const ob = this.observe(p, events, now);
                if (ob.nextInbound === null) continue;
                due.push({ p, ob });
            }
            due.sort((a, b) => a.p.decidedAtMs - b.p.decidedAtMs);
            if (due.length > 0) {
                lines.push('');
                lines.push('【瞭望小账·待对账】');
                for (const { p, ob } of due.slice(0, LOOKOUT_DUE_PROMPT_MAX)) {
                    const when = p.localTime ? p.localTime.slice(11) : '';
                    const top = p.outlooks[0];
                    const next = ob.nextInbound;
                    const how = next.how === 'steered' ? '在任务中插话' : next.how === 'continuation' ? '又补了一句' : '发来';
                    let line = `- ${p.id}：${when} 望了一眼，押的是「${top.path}」（${top.likelihood}）；之后${lagText(next.lagMs)}，他${how}「${next.text || '（非文字）'}」。`;
                    if (ob.firstSpeakBeforeNext) line += `我先开口说了「${ob.firstSpeakBeforeNext.preview}」。`;
                    line += '回头方便时用 qq_lookout（action=对账）拿真实结果对一对；不用向他汇报小账。';
                    lines.push(line);
                }
                if (due.length > LOOKOUT_DUE_PROMPT_MAX) {
                    lines.push(`还有 ${due.length - LOOKOUT_DUE_PROMPT_MAX} 笔待对账，想看可以用 qq_lookout（action=待对账）。`);
                }
            }
        }
        catch (error) {
            this.log('warn', 'lookout prompt reminder failed: ' + String(error?.message ?? error));
        }
        return lines.join('\n');
    }

    /** 汇总（只读）：记了几次、对了几笔、准/偏/说不清各多少。不算「猜中率」考绩。 */
    stats(options = {}) {
        const events = this._events();
        const all = [...this._predictions(events).values()];
        const byVerdict = { '准': 0, '偏': 0, '说不清': 0 };
        let reviewed = 0;
        for (const p of all) {
            if (p.review === null) continue;
            reviewed += 1;
            byVerdict[p.review.verdict] = (byVerdict[p.review.verdict] ?? 0) + 1;
        }
        return { total: all.length, reviewed, pending: all.length - reviewed, byVerdict };
    }
}
