/**
 * 共同经历账 v0（2026-12-22 用户批准的三模块联动第一步）。
 *
 * 定位：本地、只追加、人眼可读的唯一底稿。
 *   - 发生了什么事（谁发来的原话、消息编号）
 *   - 我实际怎么表达（发出的文字/图片/表情、消息编号）
 *   - 感受记录（qq_feel 的那一笔；评价/需要/确定度/调节办法作为可选记录）
 *   - 回应：用户的下一条消息挂到上一条经历的「回应」上
 *
 * 铁律：
 *   1. 只追加，不改旧行；修订由后续事件引用旧编号。
 *   2. v0 只写不读：没有任何情绪/表达逻辑会读这本账来改变行为。
 *   3. 任何记账失败都只记日志，绝不影响收发消息。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
const CONTINUATION_WINDOW_MS = 30 * 60 * 1000;
const NEW_PROACTIVE_EPISODE_GAP_MS = 60 * 60 * 1000;
const MAX_RAW_TEXT = 4000;
export const LEDGER_VERSION = 1;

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

function safeText(value, max = MAX_RAW_TEXT) {
    if (value === undefined || value === null) return '';
    let text = typeof value === 'string' ? value : String(value);
    if (text.length > max) text = text.slice(0, max) + '…';
    return text;
}

function isNoticeText(text) {
    return typeof text === 'string' && /^(?:⚠️|⏳|✔|🫧)/u.test(text.trimStart());
}

/** 把 OneBot 出站 segments 整理成可读、可审的摘要（保留文字原文，图/语音只留类型）。 */
export function summarizeSegments(segments) {
    const out = [];
    let fullText = '';
    let images = 0;
    if (Array.isArray(segments)) {
        for (const seg of segments) {
            if (!seg || typeof seg !== 'object') continue;
            const type = String(seg.type ?? 'unknown');
            const data = seg.data ?? {};
            if (type === 'text') {
                const t = safeText(data.text);
                if (t !== '') {
                    out.push({ type: 'text', text: t });
                    fullText += (fullText ? '\n' : '') + t;
                }
            }
            else if (type === 'image') {
                images += 1;
                out.push({ type: 'image' });
            }
            else if (type === 'reply') {
                out.push({ type: 'reply', to: String(data.id ?? '') });
            }
            else if (type === 'at') {
                out.push({ type: 'at', qq: String(data.qq ?? '') });
            }
            else if (type === 'record') {
                out.push({ type: 'record' });
            }
            else if (type === 'video') {
                out.push({ type: 'video' });
            }
            else if (type === 'file') {
                out.push({ type: 'file', name: safeText(data.name ?? data.file ?? '', 200) });
            }
            else if (type === 'face') {
                out.push({ type: 'face', id: String(data.id ?? '') });
            }
            else {
                out.push({ type: type.slice(0, 24) });
            }
        }
    }
    return {
        segments: out,
        text: fullText,
        preview: fullText.replace(/\s+/g, ' ').slice(0, 160),
        chars: fullText.length,
        images,
    };
}

/**
 * 只追加的经历账。
 */
export class ExperienceLedger {
    /**
     * @param {{dir:string, log?:(level:string, msg:string)=>void, now?:()=>number}} options
     */
    constructor(options) {
        if (!options || typeof options.dir !== 'string' || options.dir === '') {
            throw new Error('ExperienceLedger requires a directory');
        }
        this.dir = options.dir;
        this.file = path.join(options.dir, 'ledger.jsonl');
        this.log = options.log ?? (() => {});
        this.now = options.now ?? (() => Date.now());
        /** chatId → {episodeId, chatId, kind, openedAt, hasExpression, lastExpressionAt, expressionIds} */
        this.latestByChat = new Map();
        /** 'YYYYMMDD' → 已用最大序号 */
        this.seqByDay = new Map();
        this._load();
    }

    _load() {
        try {
            if (!fs.existsSync(this.file)) return;
            const raw = fs.readFileSync(this.file, 'utf8');
            for (const line of raw.split(/\r?\n/)) {
                if (!line.trim()) continue;
                let rec;
                try { rec = JSON.parse(line); } catch { continue; }
                if (!rec || typeof rec !== 'object') continue;
                if (typeof rec.episodeId === 'string') {
                    const m = /^(\d{8})-\d{6}-(\d+)$/.exec(rec.episodeId);
                    if (m) {
                        const n = Number(m[2]);
                        if (Number.isFinite(n)) this.seqByDay.set(m[1], Math.max(this.seqByDay.get(m[1]) ?? 0, n));
                    }
                }
                const chatId = typeof rec.chatId === 'string' ? rec.chatId : undefined;
                if (chatId === undefined) continue;
                if (rec.type === 'episode.opened' && typeof rec.episodeId === 'string') {
                    this.latestByChat.set(chatId, {
                        episodeId: rec.episodeId,
                        chatId,
                        kind: String(rec.kind ?? 'chat'),
                        openedAt: Date.parse(rec.at) || 0,
                        hasExpression: false,
                        lastExpressionAt: 0,
                        expressionIds: [],
                    });
                }
                else if (rec.type === 'expression.sent' && typeof rec.episodeId === 'string') {
                    let ep = this.latestByChat.get(chatId);
                    if (ep === undefined || ep.episodeId !== rec.episodeId) {
                        ep = {
                            episodeId: rec.episodeId, chatId, kind: 'assistant_initiated',
                            openedAt: Date.parse(rec.at) || 0, hasExpression: false, lastExpressionAt: 0, expressionIds: [],
                        };
                        this.latestByChat.set(chatId, ep);
                    }
                    ep.hasExpression = true;
                    ep.lastExpressionAt = Date.parse(rec.at) || ep.lastExpressionAt || 0;
                    if (typeof rec.messageId === 'string') ep.expressionIds.push(rec.messageId);
                }
            }
        }
        catch (error) {
            this.log('warn', 'ledger load failed (' + String(error?.message ?? error) + '); continuing with an empty in-memory view');
        }
    }

    _nextEpisodeId(now) {
        const p = partsOf(now);
        const seq = (this.seqByDay.get(p.date) ?? 0) + 1;
        this.seqByDay.set(p.date, seq);
        return `${p.date}-${p.time}-${String(seq).padStart(2, '0')}`;
    }

    _append(record) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            fs.appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8');
            return true;
        }
        catch (error) {
            this.log('warn', 'ledger append failed (' + String(error?.message ?? error) + ')');
            return false;
        }
    }

    _openEpisode(chatId, kind, trigger, now, extra = {}) {
        const episodeId = this._nextEpisodeId(now);
        const ep = {
            episodeId, chatId, kind, openedAt: now, hasExpression: false, lastExpressionAt: 0, expressionIds: [],
        };
        this.latestByChat.set(chatId, ep);
        this._append({
            v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
            type: 'episode.opened', episodeId, chatId, kind, trigger, ...extra,
        });
        return ep;
    }

    /**
     * 用户（或任意真实进站消息）到达：开新经历，或把上一条经历的回应挂上。
     * @param {{chatId:string, messageId?:string, text?:string, at?:number, nickname?:string, steered?:boolean}} input
     */
    recordInbound(input) {
        const now = typeof input.at === 'number' ? input.at : this.now();
        const chatId = String(input.chatId ?? '');
        if (chatId === '') return null;
        const messageId = input.messageId === undefined || input.messageId === null ? '' : String(input.messageId);
        const text = safeText(input.text ?? '');
        const latest = this.latestByChat.get(chatId);
        if (input.steered === true) {
            // 任务进行中的插话：属于当前这一场交流，不算对上一轮的「回应」另起一段。
            let ep = latest;
            if (ep === undefined || now - ep.openedAt > 6 * 3600 * 1000) {
                ep = this._openEpisode(chatId, 'chat', 'user', now, {
                    inbound: { messageId, text, at: new Date(now).toISOString(), nickname: input.nickname ?? '', steered: true },
                });
            }
            else {
                this._append({
                    v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
                    type: 'inbound.received', episodeId: ep.episodeId, chatId, messageId, text,
                    nickname: input.nickname ?? '', steered: true,
                });
            }
            return { episodeId: ep.episodeId, opened: false, steered: true };
        }
        if (latest !== undefined) {
            if (latest.hasExpression) {
                // 我上一轮已经说过话：这条是上一条经历的「回应」，同时是新的一段经历。
                const lagMs = Math.max(0, now - (latest.lastExpressionAt || latest.openedAt));
                this._append({
                    v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
                    type: 'response.received', episodeId: latest.episodeId, chatId, messageId, text, lagMs,
                    fromNextEpisode: true,
                });
                const ep = this._openEpisode(chatId, 'chat', 'user', now, {
                    inbound: { messageId, text, at: new Date(now).toISOString(), nickname: input.nickname ?? '', role: input.role ?? '' },
                    after: latest.episodeId,
                });
                return { episodeId: ep.episodeId, opened: true, responseTo: latest.episodeId };
            }
            if (now - latest.openedAt <= CONTINUATION_WINDOW_MS) {
                // 我还没开口，他又补了一句：算同一段经历里的连续进话。
                this._append({
                    v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
                    type: 'inbound.received', episodeId: latest.episodeId, chatId, messageId, text,
                    nickname: input.nickname ?? '', steered: false,
                });
                return { episodeId: latest.episodeId, opened: false };
            }
        }
        const ep = this._openEpisode(chatId, 'chat', 'user', now, {
            inbound: { messageId, text, at: new Date(now).toISOString(), nickname: input.nickname ?? '', role: input.role ?? '' },
        });
        return { episodeId: ep.episodeId, opened: true };
    }

    /**
     * 记录实际发出去的一条消息（文字/图片/表情等）。由 outbound.sendMsg 成功后调用。
     * @param {{chatId:string, messageId?:string, segments:any[], at?:number}} input
     */
    recordExpression(input) {
        const now = typeof input.at === 'number' ? input.at : this.now();
        const chatId = String(input.chatId ?? '');
        if (chatId === '') return null;
        let ep = this.latestByChat.get(chatId);
        const gap = ep !== undefined && ep.hasExpression ? now - (ep.lastExpressionAt || ep.openedAt) : 0;
        if (ep === undefined || (ep.hasExpression && gap > NEW_PROACTIVE_EPISODE_GAP_MS)) {
            ep = this._openEpisode(chatId, 'assistant_initiated', 'assistant', now);
        }
        else if (ep.hasExpression && ep.kind === 'assistant_initiated' && now - ep.openedAt > NEW_PROACTIVE_EPISODE_GAP_MS) {
            ep = this._openEpisode(chatId, 'assistant_initiated', 'assistant', now);
        }
        const summary = summarizeSegments(input.segments);
        const messageId = input.messageId === undefined || input.messageId === null ? '' : String(input.messageId);
        const notice = isNoticeText(summary.text);
        const ok = this._append({
            v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
            type: 'expression.sent', episodeId: ep.episodeId, chatId, messageId, notice,
            segments: summary.segments, text: summary.text, preview: summary.preview, chars: summary.chars, images: summary.images,
        });
        if (ok) {
            ep.hasExpression = true;
            ep.lastExpressionAt = now;
            if (messageId !== '') ep.expressionIds.push(messageId);
        }
        return { episodeId: ep.episodeId, messageId, notice };
    }

    /**
     * 记录一次 qq_feel（可选带评价/需要/确定度/调节办法）。
     * 只写账，不动任何情绪数值；情绪引擎自己的 history 另由 engine 记录（带同一 episodeId）。
     * @param {{chatId:string, data:any, at?:number}} input
     */
    recordFeeling(input) {
        const now = typeof input.at === 'number' ? input.at : this.now();
        const chatId = String(input.chatId ?? '');
        if (chatId === '') return null;
        let ep = this.latestByChat.get(chatId);
        if (ep === undefined || now - (ep.lastExpressionAt || ep.openedAt) > 6 * 3600 * 1000) {
            ep = this._openEpisode(chatId, 'inner', 'feeling', now);
        }
        const d = input.data && typeof input.data === 'object' ? input.data : {};
        const record = {
            v: LEDGER_VERSION, at: new Date(now).toISOString(), localTime: partsOf(now).local,
            type: 'feeling.recorded', episodeId: ep.episodeId, chatId,
            feelings: Array.isArray(d.feelings) ? d.feelings : [],
            why: safeText(d.why ?? '', 400),
        };
        for (const key of ['compound', 'meta', 'urge', 'appraisal', 'agency', 'coping', 'expectancy', 'regulation']) {
            if (typeof d[key] === 'string' && d[key].trim() !== '') record[key] = safeText(d[key].trim(), 400);
        }
        if (Array.isArray(d.needs) && d.needs.length > 0) record.needs = d.needs;
        if (Array.isArray(d.regulationWays) && d.regulationWays.length > 0) record.regulationWays = d.regulationWays;
        if (Number.isFinite(d.certainty)) record.certainty = d.certainty;
        if (Number.isFinite(d.regulationEffect)) record.regulationEffect = d.regulationEffect;
        if (d.importance === '轻' || d.importance === '中' || d.importance === '重') record.importance = d.importance;
        if (d.rumination === true) record.rumination = true;
        this._append(record);
        return { episodeId: ep.episodeId };
    }

    /** 给 qq_feel / 情绪 history 用：当前这场交流的编号（找不到近 6 小时的经历就返回 undefined）。 */
    currentEpisodeId(chatId, now = this.now()) {
        const ep = this.latestByChat.get(chatId);
        if (ep === undefined) return undefined;
        if (now - (ep.lastExpressionAt || ep.openedAt) > 6 * 3600 * 1000) return undefined;
        return ep.episodeId;
    }

    /** 通用追加（给对账/补记留口）。 */
    appendNote(type, data) {
        return this._append({ v: LEDGER_VERSION, at: new Date(this.now()).toISOString(), type, ...data });
    }
}

export function ledgerPathsFromWorkspace(workspacePath) {
    const dir = path.join(workspacePath, 'experience');
    return { dir, file: path.join(dir, 'ledger.jsonl') };
}
