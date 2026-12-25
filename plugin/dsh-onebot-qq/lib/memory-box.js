/**
 * 记忆箱 v0（2026-12-23 用户拍板「把昨天聊的那两项做了」——记忆系统重设计·影子试行）。
 *
 * 按白话草案落地的一本只往后添的流水账 + 挂在每条/每个事件上的签：
 *   - 原料 raw：谁说的（你 / 我 / 别人 / 系统）、原话是什么、什么口气（亲口/确认/转述/原话/观察/推断/感受/对账/他人原话/系统提示）。
 *     自动从共同经历账（experience/ledger.jsonl）同步，不靠事后凭印象誊抄；也可手动补（桌面端、网上读到的、转述）。
 *   - 事件 event：当前按经历账的 episode 边界自动起一个包裹（短名先空着，由我事后用 qq_memory 补）；
 *     里头装着当时的原料引用、在场的人、我事后补的「发生了啥」与主题签。
 *   - 签：谁说的 / 多久以前（现算，不存死）/ 现在还算不算数 / 跟什么有关 / 从哪来（refs）/ 冷还是热。
 *   - 箱子：热箱、冷箱、近事箱（近 72 小时，不管轻重先放最顺手的）、私箱（我自己的 notes，永远归私箱）、
 *     垃圾桶（2026-12-24 v1：我自己把暂时不想惦记的回忆放进去 = 暂时遗忘，原账一笔不删；
 *     平时取用不摆出来，被线索碰醒就浮上来一阵子，约 7 天没人再碰自己沉回去，下回还能再被碰醒）。
 *   - 结论 conclusion：必须挂回原料/事件/旧结论当凭证；可标「待核对」（还没想透 / 新旧对不上）；
 *     核不了时先用价值判断初审（写明是掂量出来的），再用事实终审；验错了改判，旧判断留着标「后来发现想错了」。
 *     可挂反方席：对面最强的说法是啥 / 要是他出发点是好的怎么解释。
 *   - 取用 recall：顺着签找（query / about / box / who），只返回几口合适的箱子，不把整库倒出来；
 *     捞到冷箱的旧东西记下是被哪件事/哪句话点亮的（by），被点着的冷箱进热箱。
 *   - 垃圾桶 v1 之前是只写不读的影子试行；现在引擎仍只在我调用 qq_memory 时读写、
 *     不自己渲染提示词；只有被碰醒的桶内条目由 bridge 的 channel:memory-trash 拿一小条提醒给我。
 *     旧记忆库、日记、备份、经历账原样不动；本模块自己只追加写 workspace/memory-box/box.jsonl（从不删除）。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
export const MEMORY_BOX_VERSION = 1;
/** 近事箱：不管轻重，刚发生的先放最顺手的地方（默认 72 小时）。 */
export const NEAR_WINDOW_MS = 72 * 3600 * 1000;
/** 冷箱被点亮/标热后，多久算「还热着」（2026-12-23 用户拍板：14 天，长一点好）。 */
export const HOT_WINDOW_MS = 14 * 24 * 3600 * 1000;
/**
 * 垃圾桶 v1（2026-12-24 00:24 用户拍板「先整体做吧，大不了后面再出 2.0 版本」）：
 * 我自己把暂时不想惦记的回忆放进垃圾桶 = 暂时遗忘；平时取用/看事件不摆出来。
 * 哪天被线索碰醒，就浮出来一阵子；TRASH_AWAKE_MS（默认 7 天）内没人再碰，自己沉回去；下回还能再被碰醒。
 * 原账一笔不删、只追加 trash.* 记录（扔进 / 碰醒 / 盖回去 / 已看过唤醒提示）。
 */
export const TRASH_AWAKE_MS = 7 * 24 * 3600 * 1000;
export const TRASH_SLEEPING = '在垃圾桶里';
export const TRASH_AWAKE = '醒着';
export const BOX_NEAR = '近事箱';
export const BOX_HOT = '热箱';
export const BOX_COLD = '冷箱';
export const BOX_PRIVATE = '私箱';
export const BOX_TRASH = '垃圾桶';
export const BOXES = Object.freeze([BOX_NEAR, BOX_HOT, BOX_COLD, BOX_PRIVATE, BOX_TRASH]);
export const SPEAKERS = Object.freeze(['你', '我', '别人', '系统']);
export const CERTAINTIES = Object.freeze(['亲口', '确认', '转述', '原话', '观察', '推断', '感受', '对账', '他人原话', '系统提示']);
export const CONCLUSION_STATUS = Object.freeze(['有效', '待核对', '已取代']);
export const PENDING_REASONS = Object.freeze(['还没想透', '新旧对不上']);
export const REVISE_KINDS = Object.freeze(['改判', '取代', '待核对', '初审', '终审']);
export const FINAL_VERDICTS = Object.freeze(['站住了', '想错了', '说不清']);
const MAX_TEXT = 4000;
const MAX_STATEMENT = 600;
const MAX_NOTE = 2000;
const MAX_WHAT = 1500;
const MAX_TAG = 16;
const MAX_TAGS = 10;
const MAX_CUE = 24;
const MAX_CUES = 12;
const MAX_NOTE_FIELD = 600;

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
function iso(ms) { return new Date(ms).toISOString(); }
function cleanLine(value, max) {
    if (value === undefined || value === null) return '';
    return String(value).replace(/\s+/g, ' ').trim().slice(0, max);
}
function safeText(value, max = MAX_TEXT) {
    if (value === undefined || value === null) return '';
    const s = typeof value === 'string' ? value : String(value);
    return s.length > max ? s.slice(0, max) + '…' : s;
}
function normalizeTags(input) {
    const arr = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(/[,，、]/u) : []);
    const out = [];
    for (const v of arr) {
        const t = cleanLine(v, MAX_TAG);
        if (t !== '' && !out.includes(t)) out.push(t);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}
function normalizeNames(input) {
    const arr = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(/[,，、]/u) : []);
    const out = [];
    for (const v of arr) {
        const t = cleanLine(v, 40);
        if (t !== '' && !out.includes(t)) out.push(t);
        if (out.length >= 16) break;
    }
    return out;
}
function counterSeatOf(input) {
    if (!input || typeof input !== 'object') return undefined;
    const strongestOpposite = cleanLine(input.strongestOpposite, MAX_NOTE_FIELD);
    const goodFaith = cleanLine(input.goodFaith, MAX_NOTE_FIELD);
    if (strongestOpposite === '' && goodFaith === '') return undefined;
    return {
        ...(strongestOpposite !== '' ? { strongestOpposite } : {}),
        ...(goodFaith !== '' ? { goodFaith } : {}),
    };
}
/** 把一句线索切成整句 + 所有二字片段（中文没有空格也能顺着签找）。 */
function gramsOf(q) {
    const s = String(q ?? '').toLowerCase().replace(/[\s，。！？、,.!?;；:："'“”‘’（）()【】\[\]《》<>~`·…—-]+/g, '');
    const out = new Set();
    if (s === '') return [];
    out.add(s);
    if (s.length >= 2) for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
    return [...out];
}
function hitCount(hay, grams) {
    let n = 0;
    for (const g of grams) if (hay.includes(g)) n += 1;
    return n;
}
function previewOf(text, max = 120) {
    return safeText(String(text ?? '').replace(/\s+/g, ' ').trim(), max);
}
/** 垃圾桶的线索签：以后碰到这些词/人/物/话，就可能把桶里的东西碰醒。 */
function normalizeCues(input) {
    const arr = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(/[,，、\n]/u) : []);
    const out = [];
    for (const v of arr) {
        const t = cleanLine(v, MAX_CUE);
        if (t.length < 2) continue;
        if (!out.includes(t)) out.push(t);
        if (out.length >= MAX_CUES) break;
    }
    return out;
}

export class MemoryBox {
    /**
     * @param {{dir:string, ledgerFile?:string, log?:(level:string,msg:string)=>void, now?:()=>number}} options
     */
    constructor(options) {
        if (!options || typeof options.dir !== 'string' || options.dir === '') {
            throw new Error('MemoryBox requires a directory');
        }
        this.dir = options.dir;
        this.file = path.join(this.dir, 'box.jsonl');
        this.ledgerFile = typeof options.ledgerFile === 'string' ? options.ledgerFile : '';
        this.log = options.log ?? (() => {});
        this.now = options.now ?? (() => Date.now());
        this._reset();
        this._load();
    }

    _reset() {
        this.raws = new Map();
        this.events = new Map();
        this.conclusions = new Map();
        this.notes = new Map();
        this.litBy = new Map();
        this.trash = new Map(); // 垃圾桶：key = 被放进去的条目编号（ref）
        this.seenMessages = new Set();
        this.maxLedgerLine = 0;
        this.recallCount = 0;
    }

    _load() {
        try {
            if (!fs.existsSync(this.file)) return;
            const raw = fs.readFileSync(this.file, 'utf8');
            for (const line of raw.split(/\r?\n/)) {
                if (!line.trim()) continue;
                let rec;
                try { rec = JSON.parse(line); } catch { continue; }
                if (rec && typeof rec === 'object') this._apply(rec);
            }
        }
        catch (error) {
            this.log('warn', 'memory-box load failed (' + String(error?.message ?? error) + '); continuing with an empty in-memory view');
        }
    }

    _append(rec) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            fs.appendFileSync(this.file, JSON.stringify(rec) + '\n', 'utf8');
        }
        catch (error) {
            throw new Error('memory-box append failed: ' + String(error?.message ?? error));
        }
        this._apply(rec);
        return rec;
    }

    _linkRawToEvent(eventId, rawId) {
        if (typeof eventId !== 'string' || eventId === '') return;
        const ev = this.events.get(eventId);
        if (ev === undefined) return;
        if (!ev.rawRefs.includes(rawId)) ev.rawRefs.push(rawId);
    }

    _apply(rec) {
        const type = rec?.type;
        if (typeof type !== 'string') return;
        const atMs = Number.isFinite(rec.atMs) ? rec.atMs : Date.parse(rec.at ?? '');
        if (type === 'raw.received') {
            if (typeof rec.id !== 'string') return;
            this.raws.set(rec.id, { ...rec, atMs: Number.isFinite(atMs) ? atMs : 0 });
            const ref = rec.ref && typeof rec.ref === 'object' ? rec.ref : {};
            if (Number.isFinite(ref.ledgerLine)) this.maxLedgerLine = Math.max(this.maxLedgerLine, ref.ledgerLine);
            if (typeof rec.eventId === 'string' && rec.eventId !== '') this._linkRawToEvent(rec.eventId, rec.id);
            if (rec.speaker === '你' && typeof ref.messageId === 'string' && ref.messageId !== '') {
                this.seenMessages.add(String(rec.chatId ?? '') + '\n' + String(ref.messageId));
            }
            return;
        }
        if (type === 'event.opened') {
            if (typeof rec.id !== 'string' || this.events.has(rec.id)) return;
            this.events.set(rec.id, {
                id: rec.id,
                episodeId: typeof rec.episodeId === 'string' ? rec.episodeId : '',
                chatId: typeof rec.chatId === 'string' ? rec.chatId : '',
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : this.now(), localTime: rec.localTime ?? '',
                kind: rec.kind ?? 'chat',
                shortName: typeof rec.shortName === 'string' ? rec.shortName : '',
                what: typeof rec.what === 'string' ? rec.what : '',
                whoPresent: Array.isArray(rec.whoPresent) ? [...rec.whoPresent] : [],
                about: Array.isArray(rec.about) ? [...rec.about] : [],
                rawRefs: [],
                hot: rec.hot === true, private: rec.private === true,
                auto: rec.auto === true,
            });
            return;
        }
        if (type === 'event.updated') {
            const ev = typeof rec.id === 'string' ? this.events.get(rec.id) : undefined;
            if (ev === undefined) return;
            if (typeof rec.shortName === 'string') ev.shortName = rec.shortName;
            if (typeof rec.what === 'string') ev.what = rec.what;
            if (typeof rec.stillCounts === 'string') ev.stillCounts = rec.stillCounts;
            if (Array.isArray(rec.about)) ev.about = [...rec.about];
            if (Array.isArray(rec.whoPresent)) ev.whoPresent = [...rec.whoPresent];
            if (Array.isArray(rec.addRawRefs)) for (const rid of rec.addRawRefs) this._linkRawToEvent(ev.id, rid);
            if (typeof rec.hot === 'boolean') ev.hot = rec.hot;
            if (typeof rec.private === 'boolean') ev.private = rec.private;
            return;
        }
        if (type === 'event.merged') {
            // 并事件（2026-12-23 用户拍板：先各端各记，真是同一件时由我手动并）。
            // 只记一笔合并；被并的事件留在账上标 mergedInto，原料/主题签/在场的人并进目标事件。
            const from = typeof rec.from === 'string' ? this.events.get(rec.from) : undefined;
            const into = typeof rec.into === 'string' ? this.events.get(rec.into) : undefined;
            if (from === undefined || into === undefined || from === into) return;
            for (const rid of from.rawRefs) if (!into.rawRefs.includes(rid)) into.rawRefs.push(rid);
            for (const t of from.about) if (!into.about.includes(t)) into.about.push(t);
            for (const w of from.whoPresent) if (!into.whoPresent.includes(w)) into.whoPresent.push(w);
            from.mergedInto = into.id;
            from.mergedAt = rec.at ?? '';
            if (typeof rec.note === 'string') from.mergeNote = rec.note;
            return;
        }
        if (type === 'conclusion.recorded') {
            if (typeof rec.id !== 'string' || this.conclusions.has(rec.id)) return;
            this.conclusions.set(rec.id, {
                id: rec.id,
                statement: typeof rec.statement === 'string' ? rec.statement : '',
                refs: Array.isArray(rec.refs) ? [...rec.refs] : [],
                about: Array.isArray(rec.about) ? [...rec.about] : [],
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : 0, localTime: rec.localTime ?? '',
                status: CONCLUSION_STATUS.includes(rec.status) ? rec.status : '有效',
                pendingReason: typeof rec.pendingReason === 'string' ? rec.pendingReason : undefined,
                valueJudgment: typeof rec.valueJudgment === 'string' ? rec.valueJudgment : undefined,
                counterSeat: rec.counterSeat && typeof rec.counterSeat === 'object' ? { ...rec.counterSeat } : undefined,
                stage: rec.status === '待核对' ? 'pending' : 'active',
                preliminary: null,
                final: null,
                history: [],
                sunlight: [],
                supersededBy: undefined,
            });
            return;
        }
        if (type === 'conclusion.revised') {
            const c = typeof rec.id === 'string' ? this.conclusions.get(rec.id) : undefined;
            if (c === undefined) return;
            const entry = {
                kind: rec.kind, note: rec.note ?? '', at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : 0, localTime: rec.localTime ?? '',
                ...(typeof rec.statement === 'string' ? { statement: rec.statement } : {}),
                ...(typeof rec.verdict === 'string' ? { verdict: rec.verdict } : {}),
            };
            c.history.push(entry);
            if (rec.kind === '改判' && typeof rec.statement === 'string' && rec.statement !== '') {
                c.history.push({ kind: '旧说法', statement: c.statement, at: c.at });
                c.statement = rec.statement;
                c.status = '有效';
                c.stage = 'revised';
                c.pendingReason = undefined;
            }
            else if (rec.kind === '取代') {
                c.status = '已取代';
                c.supersededBy = typeof rec.by === 'string' ? rec.by : undefined;
                c.stage = 'superseded';
            }
            else if (rec.kind === '待核对') {
                c.status = '待核对';
                c.pendingReason = typeof rec.pendingReason === 'string' && rec.pendingReason !== '' ? rec.pendingReason : '还没想透';
                c.stage = 'pending';
            }
            else if (rec.kind === '初审') {
                c.preliminary = { text: typeof rec.valueJudgment === 'string' ? rec.valueJudgment : '', note: rec.note ?? '', at: rec.at ?? '' };
                c.stage = 'value-tentative';
                if (c.status !== '已取代') c.status = '待核对';
            }
            else if (rec.kind === '终审') {
                c.final = { verdict: rec.verdict, note: rec.note ?? '', at: rec.at ?? '' };
                if (rec.verdict === '站住了') {
                    c.status = '有效';
                    c.stage = 'confirmed';
                    c.pendingReason = undefined;
                }
                else if (rec.verdict === '想错了') {
                    c.history.push({ kind: '旧判断', statement: c.statement, at: c.at });
                    c.status = '已取代';
                    c.stage = 'revised';
                    c.pendingReason = undefined;
                }
            }
            if (typeof rec.valueJudgment === 'string' && rec.valueJudgment !== '') c.valueJudgment = rec.valueJudgment;
            if (rec.counterSeat && typeof rec.counterSeat === 'object') c.counterSeat = { ...rec.counterSeat };
            return;
        }
        if (type === 'private.noted') {
            if (typeof rec.id !== 'string' || this.notes.has(rec.id)) return;
            this.notes.set(rec.id, {
                id: rec.id,
                text: typeof rec.text === 'string' ? rec.text : '',
                about: Array.isArray(rec.about) ? [...rec.about] : [],
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : 0, localTime: rec.localTime ?? '',
                counterSeat: rec.counterSeat && typeof rec.counterSeat === 'object' ? { ...rec.counterSeat } : undefined,
                perspectives: typeof rec.perspectives === 'string' ? rec.perspectives : undefined,
                multiLens: typeof rec.multiLens === 'string' ? rec.multiLens : undefined,
                sunlight: [],
            });
            return;
        }
        if (type === 'box.lit') {
            if (!Array.isArray(rec.refs)) return;
            for (const ref of rec.refs) {
                if (typeof ref !== 'string' || ref === '') continue;
                this.litBy.set(ref, { atMs: Number.isFinite(atMs) ? atMs : this.now(), by: rec.by ?? '', at: rec.at ?? '' });
            }
            return;
        }
        if (type === 'sunlight.logged') {
            const entry = { note: rec.note ?? '', at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : 0 };
            const c = typeof rec.id === 'string' ? this.conclusions.get(rec.id) : undefined;
            if (c !== undefined) { c.sunlight.push(entry); return; }
            const n = typeof rec.id === 'string' ? this.notes.get(rec.id) : undefined;
            if (n !== undefined) n.sunlight.push(entry);
            return;
        }
        if (type === 'trash.thrown') {
            // 2026-12-24 垃圾桶 v1：我自己把暂时不想惦记的回忆放进垃圾桶（只追加一笔，原条目一笔不动）。
            if (typeof rec.ref !== 'string' || rec.ref === '' || this.trash.has(rec.ref)) return;
            this.trash.set(rec.ref, {
                id: typeof rec.id === 'string' ? rec.id : '',
                ref: rec.ref,
                kind: typeof rec.kind === 'string' ? rec.kind : '',
                why: typeof rec.why === 'string' ? rec.why : '',
                cues: Array.isArray(rec.cues) ? [...rec.cues] : [],
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : 0, localTime: rec.localTime ?? '',
                wakes: [], sinks: [],
                lastWakeAtMs: undefined, lastWake: null,
                lastSinkAtMs: undefined, lastSink: null,
                noticedWakeAtMs: undefined,
            });
            return;
        }
        if (type === 'trash.woken') {
            const item = typeof rec.ref === 'string' ? this.trash.get(rec.ref) : undefined;
            if (item === undefined) return;
            const wake = {
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : this.now(), localTime: rec.localTime ?? '',
                by: typeof rec.by === 'string' ? rec.by : '', trigger: typeof rec.trigger === 'string' ? rec.trigger : '线索',
                matched: Array.isArray(rec.matched) ? [...rec.matched] : [],
            };
            item.wakes.push(wake);
            item.lastWake = wake;
            item.lastWakeAtMs = wake.atMs;
            return;
        }
        if (type === 'trash.sunk') {
            const item = typeof rec.ref === 'string' ? this.trash.get(rec.ref) : undefined;
            if (item === undefined) return;
            const sink = {
                at: rec.at ?? '', atMs: Number.isFinite(atMs) ? atMs : this.now(), localTime: rec.localTime ?? '',
                auto: rec.auto === true, note: typeof rec.note === 'string' ? rec.note : '',
            };
            item.sinks.push(sink);
            item.lastSink = sink;
            item.lastSinkAtMs = sink.atMs;
            return;
        }
        if (type === 'trash.noticed') {
            const item = typeof rec.ref === 'string' ? this.trash.get(rec.ref) : undefined;
            if (item === undefined) return;
            const wakeAt = Number.isFinite(rec.wakeAtMs) ? rec.wakeAtMs : atMs;
            if (Number.isFinite(wakeAt)) item.noticedWakeAtMs = Math.max(item.noticedWakeAtMs ?? -Infinity, wakeAt);
            return;
        }
        if (type === 'recall.used') {
            this.recallCount += 1;
        }
    }

    // ------------------------------------------------------------ 冷热与签

    /** 事件这口箱子现在归哪：垃圾桶（睡着时）> 私箱 > 近事箱（72h 内）> 热箱（标热或近 14 天被点亮/常翻）> 冷箱。 */
    boxOfEvent(ev, now = this.now()) {
        if (this._trashStateOf(ev.id, now) === 'sleeping') return BOX_TRASH;
        if (ev.private === true) return BOX_PRIVATE;
        if (now - ev.atMs <= NEAR_WINDOW_MS) return BOX_NEAR;
        if (ev.hot === true) return BOX_HOT;
        const lit = this.litBy.get(ev.id);
        if (lit !== undefined && now - lit.atMs <= HOT_WINDOW_MS) return BOX_HOT;
        return BOX_COLD;
    }

    boxOfConclusion(c, now = this.now()) {
        if (this._trashStateOf(c.id, now) === 'sleeping') return BOX_TRASH;
        if (c.status === '已取代') return BOX_COLD;
        if (c.stage === 'confirmed' || (c.status === '有效')) {
            const lit = this.litBy.get(c.id);
            if (lit !== undefined && now - lit.atMs <= HOT_WINDOW_MS) return BOX_HOT;
            if (now - c.atMs <= HOT_WINDOW_MS) return BOX_HOT;
        }
        return BOX_COLD;
    }

    boxOfNote(n, now = this.now()) {
        return this._trashStateOf(n.id, now) === 'sleeping' ? BOX_TRASH : BOX_PRIVATE;
    }

    /** 这条东西在垃圾桶里的状态：没有进过桶 → null；睡着（在桶里/醒了又沉回去）→ 'sleeping'；被碰醒且没过期 → 'awake'。 */
    _trashStateOf(ref, now = this.now()) {
        const item = this.trash.get(ref);
        if (item === undefined) return null;
        if (!Number.isFinite(item.lastWakeAtMs)) return 'sleeping';
        if (Number.isFinite(item.lastSinkAtMs) && item.lastSinkAtMs >= item.lastWakeAtMs) return 'sleeping';
        if (now - item.lastWakeAtMs >= TRASH_AWAKE_MS) return 'sleeping';
        return 'awake';
    }

    _isSleepingTrash(ref, now = this.now()) {
        return this._trashStateOf(ref, now) === 'sleeping';
    }

    _refKind(ref) {
        if (typeof ref !== 'string') return null;
        const id = ref.trim();
        if (this.raws.has(id)) return 'raw';
        if (this.events.has(id)) return 'event';
        if (this.conclusions.has(id)) return 'conclusion';
        if (this.notes.has(id)) return 'note';
        return null;
    }

    _requireRefs(refs) {
        if (!Array.isArray(refs) || refs.length === 0) throw new Error('refs 不能为空：结论要挂回原料或事件的编号');
        const out = [];
        for (const r of refs) {
            const id = cleanLine(r, 80);
            if (id === '') continue;
            const kind = this._refKind(id);
            if (kind === null) throw new Error('挂不回去：找不到这条原料/事件/结论的编号 ' + id);
            if (!out.includes(id)) out.push(id);
        }
        if (out.length === 0) throw new Error('refs 不能为空：结论要挂回原料或事件的编号');
        return out;
    }

    _nextId(prefix, at, keys) {
        const p = partsOf(at);
        let max = 0;
        const re = new RegExp('^' + prefix + '-(\\d{8})-\\d{6}-(\\d+)$');
        for (const id of keys) {
            const m = re.exec(id);
            if (m && m[1] === p.date) {
                const n = Number(m[2]);
                if (Number.isFinite(n)) max = Math.max(max, n);
            }
        }
        return `${prefix}-${p.date}-${p.time}-${String(max + 1).padStart(2, '0')}`;
    }

    // ------------------------------------------------------------ 原料

    /** 手动补一条原料（自动同步只覆盖 QQ 经历账里的；桌面端、转述、网上读到的用这里补）。 */
    recordRaw(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const speaker = cleanLine(input?.speaker, 10);
        if (!SPEAKERS.includes(speaker) || speaker === '系统') throw new Error('speaker 只能是：你 / 我 / 别人');
        const certainty = cleanLine(input?.certainty, 10);
        if (!CERTAINTIES.includes(certainty) || certainty === '系统提示') throw new Error('certainty 只能是：' + CERTAINTIES.filter(x => x !== '系统提示').join(' / '));
        const text = safeText(input?.text ?? '', MAX_TEXT);
        if (text.trim() === '') throw new Error('text 不能为空：原料要留原话');
        const name = cleanLine(input?.name, 40) || speaker;
        const about = normalizeTags(input?.about);
        const p = partsOf(at);
        const id = this._nextId('rawm', at, this.raws.keys());
        const rec = {
            v: MEMORY_BOX_VERSION, type: 'raw.received', id, at: iso(at), atMs: at, localTime: p.local,
            chatId: typeof input?.chatId === 'string' ? input.chatId : '', speaker, certainty, name,
            text: safeText(input?.text, MAX_TEXT), about,
            ref: { source: cleanLine(input?.source, 80) || '手动补记' },
        };
        if (typeof input?.eventId === 'string' && input.eventId !== '') {
            const evId = this._eventId(input.eventId);
            if (evId === undefined) throw new Error('找不到这个事件：' + input.eventId);
            rec.eventId = evId;
        }
        this._append(rec);
        let woken = [];
        try { woken = this._wakeSleepingByText(rec.text, { at: this.now(), trigger: '线索', by: rec.text }); }
        catch (error) { this.log('warn', 'memory-box trash wake on recordRaw failed: ' + String(error?.message ?? error)); }
        return { ok: true, id, speaker, certainty, name, localTime: rec.localTime, ...(rec.eventId ? { eventId: rec.eventId } : {}), ...(woken.length > 0 ? { woken } : {}) };
    }

    _eventId(id) {
        if (typeof id !== 'string' || id === '') return undefined;
        if (this.events.has(id)) return id;
        if (this.events.has('ev-' + id)) return 'ev-' + id;
        return undefined;
    }

    // ------------------------------------------------------------ 事件

    recordEvent(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        const id = this._nextId('evm', at, this.events.keys());
        const rec = {
            v: MEMORY_BOX_VERSION, type: 'event.opened', id, episodeId: '', chatId: '',
            at: iso(at), atMs: at, localTime: p.local,
            kind: 'manual',
            shortName: cleanLine(input?.shortName, 40),
            what: safeText(cleanLine(input?.what, MAX_WHAT), MAX_WHAT),
            whoPresent: normalizeNames(input?.whoPresent),
            about: normalizeTags(input?.about),
            hot: input?.hot === true, private: input?.private === true, auto: false,
        };
        if (serializedEmpty(rec)) throw new Error('事件至少要有短名、发生啥、在场的人或主题签之一');
        this._append(rec);
        return this.eventCard(id);
    }

    editEvent(input) {
        const evId = this._eventId(input?.id);
        if (evId === undefined) throw new Error('找不到这个事件：' + (input?.id ?? '（没给编号）'));
        if (this.events.get(evId).mergedInto) throw new Error('这个事件已并进 ' + this.events.get(evId).mergedInto + '，别再单独改它');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        const rec = { v: MEMORY_BOX_VERSION, type: 'event.updated', id: evId, at: iso(at), atMs: at, localTime: p.local };
        let touched = 0;
        if (input?.shortName !== undefined) { rec.shortName = cleanLine(input.shortName, 40); touched += 1; }
        if (input?.what !== undefined) { rec.what = safeText(input.what, MAX_WHAT); touched += 1; }
        if (input?.about !== undefined) { rec.about = normalizeTags(input.about); touched += 1; }
        if (input?.whoPresent !== undefined) { rec.whoPresent = normalizeNames(input.whoPresent); touched += 1; }
        if (typeof input?.hot === 'boolean') { rec.hot = input.hot; touched += 1; }
        if (typeof input?.private === 'boolean') { rec.private = input.private; touched += 1; }
        if (input?.stillCounts !== undefined) { rec.stillCounts = cleanLine(input.stillCounts, 40); touched += 1; }
        if (touched === 0) throw new Error('没说要改什么（shortName / what / about / whoPresent / hot / private）');
        this._append(rec);
        return this.eventCard(evId);
    }

    /**
     * 并事件：把 from 并进 into（同一件事跨端/跨段被认出来时由我手动并）。
     * 只追加一条 event.merged；from 的原记录留着（标 mergedInto），原料/主题签/在场的人并进 into。
     */
    mergeEvents(input) {
        const fromId = this._eventId(input?.from ?? input?.id);
        const intoId = this._eventId(input?.into);
        if (fromId === undefined) throw new Error('找不到要并掉的事件：' + (input?.from ?? input?.id ?? '（没给编号）'));
        if (intoId === undefined) throw new Error('找不到要并进的事件：' + (input?.into ?? '（没给编号）'));
        if (fromId === intoId) throw new Error('不能把事件并进它自己');
        const from = this.events.get(fromId);
        if (from.mergedInto) throw new Error('这个事件已经并进 ' + from.mergedInto + ' 了');
        const note = cleanLine(input?.note, MAX_STATEMENT);
        if (note === '') throw new Error('note 不能为空：写一句为什么认定它们是同一件事');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        this._append({ v: MEMORY_BOX_VERSION, type: 'event.merged', from: fromId, into: intoId, note, at: iso(at), atMs: at, localTime: p.local });
        return { ok: true, from: fromId, into: intoId, intoCard: this.eventCard(intoId), keptFrom: { id: fromId, mergedInto: intoId, mergeNote: note } };
    }

    _rawSample(rawId) {
        const r = this.raws.get(rawId);
        if (r === undefined) return undefined;
        return { id: r.id, speaker: r.speaker, certainty: r.certainty, name: r.name, text: previewOf(r.text, 200), localTime: r.localTime };
    }

    eventCard(id, now = this.now()) {
        const evId = this._eventId(id);
        if (evId === undefined) return undefined;
        const ev = this.events.get(evId);
        const box = this.boxOfEvent(ev, now);
        const lit = this.litBy.get(ev.id);
        const what = previewOf(ev.what, 120);
        const trash = this._trashCardOf(ev.id, now);
        const visibleRaw = ev.rawRefs.filter(rid => !this._isSleepingTrash(rid, now));
        return {
            id: ev.id, episodeId: ev.episodeId, shortName: ev.shortName || '（还没起短名）', ...(what ? { what } : {}),
            at: ev.at, localTime: ev.localTime, kind: ev.kind,
            box, hot: ev.hot, private: ev.private, about: ev.about, whoPresent: ev.whoPresent,
            ...(lit ? { litBy: lit.by, litAt: lit.at } : {}),
            ...(trash ? { trash } : {}),
            rawCount: visibleRaw.length,
            raw: visibleRaw.slice(0, 8).map(rid => this._rawSample(rid)).filter(Boolean),
            ...(visibleRaw.length > 8 ? { rawMore: visibleRaw.length - 8 } : {}),
            ...(ev.mergedInto ? { mergedInto: ev.mergedInto, mergeNote: ev.mergeNote } : {}),
        };
    }

    listEvents(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(50, Math.floor(options.limit))) : 8;
        const box = typeof options.box === 'string' ? options.box : undefined;
        const items = [];
        for (const ev of this.events.values()) {
            if (ev.mergedInto) continue; // 已并进别的包裹：不重复摆出来，原记录还在账上
            const b = this.boxOfEvent(ev, now);
            // 平时不摆出睡在垃圾桶里的；要翻垃圾桶得明说 box=垃圾桶。
            if (box === BOX_TRASH) { if (b !== BOX_TRASH) continue; }
            else {
                if (b === BOX_TRASH) continue;
                if (box !== undefined && box !== '全部' && b !== box) continue;
            }
            const visibleRaw = ev.rawRefs.filter(rid => !this._isSleepingTrash(rid, now));
            items.push({ ev, b, visibleRaw });
        }
        items.sort((a, b) => b.ev.atMs - a.ev.atMs);
        return items.slice(0, limit).map(({ ev, b, visibleRaw }) => ({
            id: ev.id, shortName: ev.shortName || '（还没起短名）', time: ev.localTime, box: b,
            rawCount: visibleRaw.length,
            firstLine: visibleRaw.slice(0, 2).map(rid => previewOf(this.raws.get(rid)?.text ?? '', 40)).filter(Boolean).join(' / '),
            ...(b === BOX_TRASH ? { trash: this._trashCardOf(ev.id, now) } : {}),
        }));
    }

    // ------------------------------------------------------------ 结论

    recordConclusion(input) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const statement = cleanLine(input?.statement, MAX_STATEMENT);
        if (statement === '') throw new Error('statement 不能为空：结论要有一句明确的说法');
        const refs = this._requireRefs(input?.refs);
        const status = input?.status === undefined ? '有效' : cleanLine(input.status, 10);
        if (status !== '有效' && status !== '待核对') throw new Error('status 只能是：有效 / 待核对');
        let pendingReason;
        if (status === '待核对') {
            pendingReason = cleanLine(input?.pendingReason, 12) || '还没想透';
            if (!PENDING_REASONS.includes(pendingReason)) throw new Error('pendingReason 只能是：还没想透 / 新旧对不上');
        }
        const valueJudgment = cleanLine(input?.valueJudgment, MAX_NOTE_FIELD);
        const counterSeat = counterSeatOf({ strongestOpposite: input?.counterStrongest, goodFaith: input?.counterGoodFaith });
        const p = partsOf(at);
        const id = this._nextId('con', at, this.conclusions.keys());
        const rec = {
            v: MEMORY_BOX_VERSION, type: 'conclusion.recorded', id, at: iso(at), atMs: at, localTime: p.local,
            statement, refs, about: normalizeTags(input?.about), status,
            ...(pendingReason ? { pendingReason } : {}),
            ...(valueJudgment !== '' ? { valueJudgment } : {}),
            ...(counterSeat ? { counterSeat } : {}),
        };
        this._append(rec);
        return this.conclusionCard(id);
    }

    reviseConclusion(input) {
        const id = cleanLine(input?.id, 80);
        if (!this.conclusions.has(id)) throw new Error('找不到这条结论：' + (id || '（没给编号）'));
        const kind = cleanLine(input?.kind, 10);
        if (!REVISE_KINDS.includes(kind)) throw new Error('kind 只能是：' + REVISE_KINDS.join(' / '));
        const note = cleanLine(input?.note, MAX_STATEMENT);
        if (note === '') throw new Error('note 不能为空：写明为什么改 / 依据是什么');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        const rec = { v: MEMORY_BOX_VERSION, type: 'conclusion.revised', id, kind, note, at: iso(at), atMs: at, localTime: p.local };
        if (kind === '改判') {
            rec.statement = cleanLine(input?.statement, MAX_STATEMENT);
            if (rec.statement === '') throw new Error('改判要写新的 statement');
        }
        else if (kind === '取代') {
            const by = cleanLine(input?.by, 80);
            if (!this.conclusions.has(by) || by === id) throw new Error('by 要填另一条已存在的结论编号');
            rec.by = by;
        }
        else if (kind === '待核对') {
            const reason = cleanLine(input?.pendingReason, 12) || '还没想透';
            if (!PENDING_REASONS.includes(reason)) throw new Error('pendingReason 只能是：还没想透 / 新旧对不上');
            rec.pendingReason = reason;
        }
        else if (kind === '初审') {
            rec.valueJudgment = cleanLine(input?.valueJudgment, MAX_NOTE_FIELD);
            if (rec.valueJudgment === '') throw new Error('初审要写 valueJudgment：这是自己掂量出来的判断，不是查出来的');
        }
        else if (kind === '终审') {
            const verdict = cleanLine(input?.verdict, 10);
            if (!FINAL_VERDICTS.includes(verdict)) throw new Error('终审 verdict 只能是：站住了 / 想错了 / 说不清');
            rec.verdict = verdict;
        }
        if (typeof input?.valueJudgment === 'string' && input.valueJudgment.trim() !== '') rec.valueJudgment = cleanLine(input.valueJudgment, MAX_NOTE_FIELD);
        const counterSeat = counterSeatOf({ strongestOpposite: input?.counterStrongest, goodFaith: input?.counterGoodFaith });
        if (counterSeat) rec.counterSeat = counterSeat;
        this._append(rec);
        return this.conclusionCard(id);
    }

    conclusionCard(id, now = this.now()) {
        const c = this.conclusions.get(id);
        if (c === undefined) return undefined;
        const lit = this.litBy.get(c.id);
        const trash = this._trashCardOf(c.id, now);
        return {
            id: c.id, statement: c.statement, status: c.status, stage: c.stage, box: this.boxOfConclusion(c, now),
            ...(c.pendingReason ? { pendingReason: c.pendingReason } : {}),
            refs: c.refs, about: c.about, at: c.at, localTime: c.localTime,
            ...(c.valueJudgment ? { valueJudgment: c.valueJudgment } : {}),
            ...(c.preliminary ? { preliminary: c.preliminary } : {}),
            ...(c.final ? { final: c.final } : {}),
            ...(c.counterSeat ? { counterSeat: c.counterSeat } : {}),
            ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
            ...(c.sunlight.length > 0 ? { sunlight: c.sunlight } : {}),
            ...(c.history.length > 0 ? { history: c.history } : {}),
            ...(lit ? { litBy: lit.by, litAt: lit.at } : {}),
            ...(trash ? { trash } : {}),
        };
    }

    /** 待核对清单：还没想透 / 新旧说法对不上、还挂着「待核对」的结论（旧的在前）。纯只读；睡在垃圾桶里的不主动催。 */
    pendingConclusions(now = this.now()) {
        const out = [];
        for (const c of this.conclusions.values()) {
            if (c.status !== '待核对') continue;
            if (this._trashStateOf(c.id, now) === 'sleeping') continue;
            out.push(this.conclusionCard(c.id, now));
        }
        out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        return out;
    }

    // ------------------------------------------------------------ 私箱

    addNote(input) {
        const text = safeText(input?.text ?? '', MAX_NOTE);
        if (String(text).trim() === '') throw new Error('text 不能为空：私箱里写点真的');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        const id = this._nextId('note', at, this.notes.keys());
        const counterSeat = counterSeatOf({ strongestOpposite: input?.counterStrongest, goodFaith: input?.counterGoodFaith });
        const rec = {
            v: MEMORY_BOX_VERSION, type: 'private.noted', id, at: iso(at), atMs: at, localTime: p.local,
            text: safeText(input.text, MAX_NOTE), about: normalizeTags(input?.about),
            ...(counterSeat ? { counterSeat } : {}),
            ...(cleanLine(input?.perspectives, MAX_NOTE_FIELD) !== '' ? { perspectives: cleanLine(input.perspectives, MAX_NOTE_FIELD) } : {}),
            ...(cleanLine(input?.multiLens, MAX_NOTE_FIELD) !== '' ? { multiLens: cleanLine(input.multiLens, MAX_NOTE_FIELD) } : {}),
        };
        this._append(rec);
        return { ok: true, id, box: BOX_PRIVATE, localTime: rec.localTime };
    }

    noteCard(id, now = this.now()) {
        const n = this.notes.get(id);
        if (n === undefined) return undefined;
        const trash = this._trashCardOf(n.id, now);
        return {
            id: n.id, box: this.boxOfNote(n, now), text: n.text, about: n.about, at: n.at, localTime: n.localTime,
            ...(n.counterSeat ? { counterSeat: n.counterSeat } : {}),
            ...(n.perspectives ? { perspectives: n.perspectives } : {}),
            ...(n.multiLens ? { multiLens: n.multiLens } : {}),
            ...(n.sunlight.length > 0 ? { sunlight: n.sunlight } : {}),
            ...(trash ? { trash } : {}),
        };
    }

    // ------------------------------------------------------------ 冷热挪动 / 取用 / 晒太阳

    /** 冷箱被点亮：记下是被哪件事、哪句话点亮的（by 必填），被点着的就进热箱。 */
    lightUp(input) {
        const refs = Array.isArray(input?.refs) ? input.refs.map(r => cleanLine(r, 80)).filter(Boolean) : [];
        if (refs.length === 0) throw new Error('refs 不能为空：要照亮哪几条？');
        for (const r of refs) {
            const kind = this._refKind(r);
            if (kind !== 'event' && kind !== 'conclusion') throw new Error('只能照亮事件或结论：' + r);
        }
        const by = cleanLine(input?.by, 200);
        if (by === '') throw new Error('by 不能为空：记下是哪件事/哪句话把它钩出来的');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        this._append({ v: MEMORY_BOX_VERSION, type: 'box.lit', refs, by, at: iso(at), atMs: at, localTime: p.local });
        return { ok: true, lit: refs.length, refs, by };
    }

    // ------------------------------------------------------------ 垃圾桶 v1（暂时遗忘 / 被线索碰醒 / 醒一阵自己沉回）

    _trashItem(key) {
        const k = cleanLine(key, 80);
        if (k === '') return undefined;
        if (this.trash.has(k)) return this.trash.get(k);
        for (const it of this.trash.values()) if (it.id === k) return it;
        return undefined;
    }

    _trashPreview(item) {
        if (item.kind === 'event') {
            const ev = this.events.get(item.ref);
            if (ev === undefined) return '（这段回忆的原件还在账上）';
            const raw = ev.rawRefs.map(rid => this.raws.get(rid)?.text ?? '').find(Boolean) ?? '';
            return previewOf([ev.shortName, ev.what || raw].filter(Boolean).join('：') || '（还没起短名的一段回忆）', 160);
        }
        if (item.kind === 'conclusion') {
            const c = this.conclusions.get(item.ref);
            return c === undefined ? '（这条结论的原件还在账上）' : previewOf(c.statement, 160);
        }
        if (item.kind === 'note') {
            const n = this.notes.get(item.ref);
            return n === undefined ? '（这条私箱的原件还在账上）' : previewOf(n.text, 160);
        }
        if (item.kind === 'raw') {
            const r = this.raws.get(item.ref);
            return r === undefined ? '（这句原话的原件还在账上）' : previewOf(r.text, 160);
        }
        return '（这条记忆的原件还在账上）';
    }

    _trashCardOf(ref, now = this.now()) {
        const item = this.trash.get(ref);
        if (item === undefined) return undefined;
        const awake = this._trashStateOf(ref, now) === 'awake';
        const lastWake = item.lastWake;
        return {
            id: item.id, ref: item.ref, kind: item.kind, state: awake ? TRASH_AWAKE : TRASH_SLEEPING,
            cues: [...item.cues], ...(item.why ? { why: item.why } : {}),
            at: item.at, localTime: item.localTime, wakeCount: item.wakes.length,
            ...(awake && lastWake ? { awakeAt: lastWake.at, awakeBy: lastWake.by, awakeUntil: iso(lastWake.atMs + TRASH_AWAKE_MS) } : {}),
        };
    }

    /**
     * 把一条回忆放进垃圾桶（暂时遗忘）。只追加 trash.thrown，原条目一笔不删；
     * 只有我自己能放；要留至少一个以后可能把它碰醒的线索签（cues）。
     */
    throwIntoTrash(input) {
        const ref = cleanLine(input?.ref ?? input?.id, 80);
        if (ref === '') throw new Error('id 不能为空：告诉我要把哪条放进垃圾桶');
        const kind = this._refKind(ref);
        if (kind === null) throw new Error('找不到要放进垃圾桶的条目：' + ref);
        if (kind === 'event') {
            const ev = this.events.get(ref);
            if (ev.mergedInto) throw new Error('这个事件已并进 ' + ev.mergedInto + '，要放就放合并后的那个');
        }
        const cues = normalizeCues(input?.cues !== undefined ? input.cues : input?.about);
        if (cues.length === 0) throw new Error('cues 不能为空：留几个以后可能把它碰醒的线索签（两个字以上，比如人、物件、话、场面）');
        const why = cleanLine(input?.why ?? input?.note, MAX_STATEMENT);
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const existing = this.trash.get(ref);
        if (existing !== undefined) {
            if (this._trashStateOf(ref, at) === 'sleeping') throw new Error('它已经在垃圾桶里了：' + ref);
            throw new Error('它已经醒了、还在外面；想再放回去用「盖回去」：' + ref);
        }
        const id = this._nextId('trash', at, [...this.trash.values()].map(x => x.id));
        const p = partsOf(at);
        const rec = {
            v: MEMORY_BOX_VERSION, type: 'trash.thrown', id, ref, kind, cues,
            ...(why !== '' ? { why } : {}), at: iso(at), atMs: at, localTime: p.local,
        };
        this._append(rec);
        return { ok: true, id, ref, kind, state: TRASH_SLEEPING, cues: [...cues], ...(why ? { why } : {}), localTime: p.local };
    }

    /** 内部：把一条睡着的垃圾桶条目碰醒（只追加 trash.woken；事件/结论再点亮进热箱，醒了就摆到眼前）。 */
    _wakeTrash(item, options = {}) {
        const at = Number.isFinite(options.at) ? options.at : this.now();
        const p = partsOf(at);
        const by = cleanLine(options.by, 200) || '（没说被什么碰醒）';
        const matched = normalizeCues(options.matched ?? []);
        const trigger = cleanLine(options.trigger, 10) || '线索';
        this._append({
            v: MEMORY_BOX_VERSION, type: 'trash.woken', id: item.id, ref: item.ref, kind: item.kind,
            by, trigger, matched, at: iso(at), atMs: at, localTime: p.local,
        });
        if (item.kind === 'event' || item.kind === 'conclusion') {
            this._append({
                v: MEMORY_BOX_VERSION, type: 'box.lit', refs: [item.ref],
                by: '垃圾桶被碰醒' + (matched.length > 0 ? '（' + matched.join('、') + '）' : '') + '：' + previewOf(by, 80),
                at: iso(at), atMs: at, localTime: p.local,
            });
        }
        if (options.noticed === true) {
            this._append({
                v: MEMORY_BOX_VERSION, type: 'trash.noticed', ref: item.ref, id: item.id, wakeAtMs: at,
                at: iso(at), atMs: at, localTime: p.local,
            });
        }
        return { id: item.id, ref: item.ref, kind: item.kind, matched, by, trigger, at: iso(at), atMs: at };
    }

    /** 手动把垃圾桶里的一条捞醒（想看看它了）。已经醒着就原样返回，不重复记。 */
    wakeTrash(input) {
        const key = cleanLine(input?.ref ?? input?.id, 80);
        const item = this._trashItem(key);
        if (item === undefined) throw new Error('垃圾桶里找不到这条：' + (key || '（没给编号）'));
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        if (this._trashStateOf(item.ref, at) === 'awake') {
            return { ok: true, ...this._trashCardOf(item.ref, at), alreadyAwake: true };
        }
        const by = cleanLine(input?.by, 200) || '自己把它从垃圾桶里捞出来';
        const w = this._wakeTrash(item, { at, by, trigger: '手动', matched: [], noticed: input?.noticed !== false });
        return {
            ok: true, id: item.id, ref: item.ref, kind: item.kind, state: TRASH_AWAKE,
            awakeAt: w.at, awakeBy: by, awakeUntil: iso(at + TRASH_AWAKE_MS), wakeCount: item.wakes.length,
        };
    }

    /** 手动盖回去：还醒着也可以提前送回垃圾桶，等下次再被碰醒。 */
    sinkTrash(input) {
        const key = cleanLine(input?.ref ?? input?.id, 80);
        const item = this._trashItem(key);
        if (item === undefined) throw new Error('垃圾桶里找不到这条：' + (key || '（没给编号）'));
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        if (this._trashStateOf(item.ref, at) !== 'awake') throw new Error('它没醒着，本来就在垃圾桶里：' + item.ref);
        const note = cleanLine(input?.note, MAX_STATEMENT);
        const p = partsOf(at);
        this._append({
            v: MEMORY_BOX_VERSION, type: 'trash.sunk', ref: item.ref, id: item.id, auto: false,
            ...(note !== '' ? { note } : {}), at: iso(at), atMs: at, localTime: p.local,
        });
        return { ok: true, id: item.id, ref: item.ref, kind: item.kind, state: TRASH_SLEEPING, sunkAt: iso(at), ...(note ? { note } : {}) };
    }

    /** 内部：拿一段话去撞睡在垃圾桶里的条目，线索签对上就碰醒；返回这次被碰醒的清单。 */
    _wakeSleepingByText(text, options = {}) {
        const raw = typeof text === 'string' ? text : '';
        const hay = raw.toLowerCase().trim();
        if (hay === '') return [];
        const at = Number.isFinite(options.at) ? options.at : this.now();
        const trigger = cleanLine(options.trigger, 10) || '线索';
        const by = previewOf(options.by ?? raw, 120);
        const woke = [];
        for (const item of [...this.trash.values()]) {
            if (this._trashStateOf(item.ref, at) !== 'sleeping') continue;
            const matched = item.cues.filter(cue => {
                const cc = cue.toLowerCase();
                if (cc.length < 2) return false;
                if (hay.includes(cc)) return true;
                if (options.reverse === true && hay.length >= 2 && cc.includes(hay)) return true;
                return false;
            });
            if (matched.length === 0) continue;
            const w = this._wakeTrash(item, { at, by, trigger, matched, noticed: options.noticed === true });
            woke.push({ id: w.id, ref: w.ref, kind: w.kind, matched: [...matched], by });
        }
        return woke;
    }

    /** 公开：拿一段话/一个线索去碰垃圾桶，看会不会撞醒什么（只追加 trash.woken，不删任何东西）。 */
    wakeByCue(text, input = {}) {
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const woken = this._wakeSleepingByText(text, {
            at, trigger: input?.trigger ?? '线索', by: input?.by ?? text,
            reverse: input?.reverse === true, noticed: input?.noticed === true,
        });
        return { ok: true, woken };
    }

    /** 取走「刚被碰醒、还没提示过我」的条目（每醒一次只提示一回），准备好给提示词用。 */
    takeTrashWakeNotices(now = this.now()) {
        const out = [];
        for (const item of [...this.trash.values()]) {
            if (!Number.isFinite(item.lastWakeAtMs)) continue;
            if (Number.isFinite(item.noticedWakeAtMs) && item.noticedWakeAtMs >= item.lastWakeAtMs) continue;
            if (this._trashStateOf(item.ref, now) !== 'awake') continue;
            const w = item.lastWake;
            out.push({
                id: item.id, ref: item.ref, kind: item.kind, state: TRASH_AWAKE,
                preview: this._trashPreview(item), cues: [...item.cues],
                matched: w && Array.isArray(w.matched) ? [...w.matched] : [], wokeAt: w?.at ?? '',
                wokeBy: w?.by ?? '', trigger: w?.trigger ?? '线索', awakeUntil: iso(item.lastWakeAtMs + TRASH_AWAKE_MS),
            });
            const p = partsOf(now);
            this._append({
                v: MEMORY_BOX_VERSION, type: 'trash.noticed', ref: item.ref, id: item.id, wakeAtMs: item.lastWakeAtMs,
                at: iso(now), atMs: now, localTime: p.local,
            });
        }
        return out;
    }

    /** 看垃圾桶（只有我主动翻时才摆出来）：每条带在桶里的状态、线索签、被碰醒的次数与时间。 */
    listTrash(options = {}) {
        const now = Number.isFinite(options.now) ? options.now : this.now();
        const stateFilter = cleanLine(options.state, 10);
        const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(50, Math.floor(options.limit))) : 20;
        const items = [];
        for (const item of this.trash.values()) {
            const card = this._trashCardOf(item.ref, now);
            if (stateFilter !== '' && stateFilter !== '全部' && card.state !== stateFilter) continue;
            items.push({
                ...card, preview: this._trashPreview(item),
                ...(item.lastSink ? { lastSunkAt: item.lastSink.at, lastSunkAuto: item.lastSink.auto, ...(item.lastSink.note ? { lastSunkNote: item.lastSink.note } : {}) } : {}),
            });
        }
        items.sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
        return { ok: true, count: items.length, items: items.slice(0, limit) };
    }

    /** 顺着签取用：只拿几口合适的箱子，不把整库倒出来；捞到冷箱的记下被哪条线索点亮。 */
    recall(input) {
        const now = Number.isFinite(input?.now) ? input.now : this.now();
        const q = cleanLine(input?.query, 200);
        const tags = normalizeTags(input?.about);
        const box = cleanLine(input?.box, 10);
        const who = cleanLine(input?.who, 40);
        const limit = Number.isFinite(input?.limit) ? Math.max(1, Math.min(20, Math.floor(input.limit))) : 6;
        const by = cleanLine(input?.by, 200);
        if (q === '' && tags.length === 0 && box === '' && who === '') {
            throw new Error('给条线索再取：query / about / box / who 至少一个');
        }
        // 2026-12-24 垃圾桶 v1：取用时的线索若撞上桶里的线索签，就把它碰醒；这次已经看见了，不再弹唤醒提示。
        const wokenByQuery = q !== '' ? this._wakeSleepingByText(q, { at: now, trigger: '线索', by: '取用线索：' + q, reverse: true, noticed: true }) : [];
        const wokenNow = new Set(wokenByQuery.map(w => w.ref));
        const grams = gramsOf(q);
        const cand = [];
        for (const ev of this.events.values()) {
            if (ev.mergedInto) continue; // 已并进别的包裹：由目标包裹代表它
            const tstate = this._trashStateOf(ev.id, now);
            if (tstate === 'sleeping') continue; // 睡在垃圾桶里：平时取用不摆出来
            const b = this.boxOfEvent(ev, now);
            if (box !== '' && box !== '全部' && b !== box) continue;
            if (who !== '' && !ev.whoPresent.some(w => w.includes(who))) continue;
            const tagHits = tags.filter(t => ev.about.includes(t)).length;
            if (tags.length > 0 && tagHits === 0) continue;
            const hay = [ev.shortName, ev.what, ev.about.join(' '), ev.whoPresent.join(' ')].join(' ').toLowerCase();
            const rawHay = ev.rawRefs.filter(rid => !this._isSleepingTrash(rid, now)).slice(0, 12).map(rid => this.raws.get(rid)?.text ?? '').join(' ').toLowerCase();
            const combined = hay + ' ' + rawHay;
            const qHits = grams.length > 0 ? hitCount(combined, grams) : 0;
            const justWoke = wokenNow.has(ev.id);
            if (grams.length > 0 && qHits === 0 && !justWoke) continue;
            const score = tagHits * 4 + qHits + (justWoke ? 6 : 0) + (b === BOX_HOT ? 1 : 0) + (ev.what ? 1 : 0);
            const what = previewOf(ev.what, 120);
            const trash = this._trashCardOf(ev.id, now);
            cand.push({ score, atMs: ev.atMs, item: {
                kind: 'event', id: ev.id, box: b, shortName: ev.shortName || '（还没起短名）',
                ...(what ? { what } : {}),
                about: ev.about, who: ev.whoPresent, time: ev.localTime, rawCount: ev.rawRefs.filter(rid => !this._isSleepingTrash(rid, now)).length,
                ...(trash ? { trash: { state: trash.state, cues: trash.cues, wakeCount: trash.wakeCount, ...(trash.awakeUntil ? { awakeUntil: trash.awakeUntil } : {}) } } : {}),
            } });
        }
        for (const c of this.conclusions.values()) {
            const tstate = this._trashStateOf(c.id, now);
            if (tstate === 'sleeping') continue;
            const b = this.boxOfConclusion(c, now);
            if (box !== '' && box !== '全部' && b !== box) continue;
            const tagHits = tags.filter(t => c.about.includes(t)).length;
            if (tags.length > 0 && tagHits === 0) continue;
            const hay = [c.statement, c.about.join(' '), c.pendingReason ?? ''].join(' ').toLowerCase();
            const qHits = grams.length > 0 ? hitCount(hay, grams) : 0;
            const justWoke = wokenNow.has(c.id);
            if (grams.length > 0 && qHits === 0 && !justWoke) continue;
            const score = tagHits * 4 + qHits + (justWoke ? 6 : 0) + (c.status === '有效' ? 2 : c.status === '待核对' ? 0 : -2);
            cand.push({ score, atMs: c.atMs, item: {
                kind: 'conclusion', id: c.id, box: b, statement: c.statement, status: c.status,
                ...(c.pendingReason ? { pendingReason: c.pendingReason } : {}), about: c.about, time: c.localTime,
                refs: c.refs,
            } });
        }
        if (box === '' || box === '全部' || box === BOX_PRIVATE) {
            for (const n of this.notes.values()) {
                if (who !== '') continue;
                const tstate = this._trashStateOf(n.id, now);
                if (tstate === 'sleeping') continue;
                const tagHits = tags.filter(t => n.about.includes(t)).length;
                if (tags.length > 0 && tagHits === 0) continue;
                const hay = [n.text, n.about.join(' ')].join(' ').toLowerCase();
                const qHits = grams.length > 0 ? hitCount(hay, grams) : 0;
                const justWoke = wokenNow.has(n.id);
                if (grams.length > 0 && qHits === 0 && !justWoke) continue;
                const score = tagHits * 4 + qHits + (justWoke ? 6 : 0);
                cand.push({ score, atMs: n.atMs, item: {
                    kind: 'note', id: n.id, box: this.boxOfNote(n, now), text: previewOf(n.text, 160), about: n.about, time: n.localTime,
                } });
            }
        }
        cand.sort((a, b) => b.score - a.score || b.atMs - a.atMs);
        const items = cand.slice(0, limit).map(x => x.item);
        const coldHits = items.filter(i => i.box === BOX_COLD).map(i => i.id);
        const p = partsOf(now);
        this._append({
            v: MEMORY_BOX_VERSION, type: 'recall.used', at: iso(now), atMs: now, localTime: p.local,
            query: q, about: tags, box: box || '全部', who: who || '', by, got: items.map(i => i.id),
        });
        if (coldHits.length > 0) {
            this._append({
                v: MEMORY_BOX_VERSION, type: 'box.lit', refs: coldHits, by: by || ('线索：' + (q || tags.join(' ') || box)),
                at: iso(now), atMs: now, localTime: p.local,
            });
        }
        return { ok: true, count: items.length, items, litCold: coldHits };
    }

    /** 定期拿出去晒太阳：记录哪条想法拿出来见光了、听到什么不同说法。 */
    addSunlight(input) {
        const id = cleanLine(input?.id, 80);
        const kind = this._refKind(id);
        if (kind !== 'conclusion' && kind !== 'note') throw new Error('晒太阳要填结论或私箱条目的编号：' + (id || '（没给编号）'));
        const note = cleanLine(input?.note, MAX_STATEMENT);
        if (note === '') throw new Error('note 不能为空：写一句拿出来见了什么光 / 听到了什么说法');
        const at = Number.isFinite(input?.at) ? input.at : this.now();
        const p = partsOf(at);
        this._append({ v: MEMORY_BOX_VERSION, type: 'sunlight.logged', id, note, at: iso(at), atMs: at, localTime: p.local });
        return { ok: true, id, sunlight: note };
    }

    // ------------------------------------------------------------ 从共同经历账同步原料

    /**
     * 从共同经历账（ledger.jsonl）同步原料。幂等：只处理上次之后的新行；同一 messageId 只留一条；
     * 不改经历账本身，也不凭印象加工原话。
     */
    syncFromLedger() {
        if (this.ledgerFile === '') return { added: 0 };
        let rawText;
        try { rawText = fs.readFileSync(this.ledgerFile, 'utf8'); }
        catch (error) {
            if (error?.code !== 'ENOENT') this.log('warn', 'memory-box sync read failed: ' + String(error?.message ?? error));
            return { added: 0 };
        }
        const lines = rawText.split(/\r?\n/);
        const episodeInboundKeys = new Set();
        for (const line of lines) {
            if (!line.trim()) continue;
            try {
                const r = JSON.parse(line);
                if (r?.type === 'episode.opened' && r.inbound && r.inbound.messageId !== undefined && r.inbound.messageId !== null) {
                    episodeInboundKeys.add(String(r.chatId ?? '') + '\n' + String(r.inbound.messageId));
                }
            }
            catch { /* 坏行跳过 */ }
        }
        const ctx = { episodeInboundKeys, gateEpisode: new Map(), lookEpisode: new Map() };
        for (const r of this.raws.values()) {
            if (typeof r.gateId === 'string' && typeof r.eventId === 'string') ctx.gateEpisode.set('gate:' + r.gateId, r.eventId);
            if (typeof r.lookoutId === 'string' && typeof r.eventId === 'string') ctx.lookEpisode.set('lookout:' + r.lookoutId, r.eventId);
        }
        let added = 0;
        let lineNo = 0;
        const newTexts = [];
        for (const line of lines) {
            lineNo += 1;
            if (!line.trim()) continue;
            if (lineNo <= this.maxLedgerLine) continue;
            let rec;
            try { rec = JSON.parse(line); } catch { continue; }
            if (!rec || typeof rec !== 'object') continue;
            const produced = this._mapLedgerRecord(rec, lineNo, ctx);
            let wrote = false;
            for (const out of produced) {
                if (out.type === 'raw.received' && this.raws.has(out.id)) continue;
                if (out.type === 'event.opened' && this.events.has(out.id)) continue;
                this._append(out);
                added += 1;
                wrote = true;
                // 2026-12-24 垃圾桶 v1：新来的原话/我的新表达拿来撞一撞桶里的线索签（系统提示不算）。
                if (out.type === 'raw.received' && out.speaker !== '系统' && out.certainty !== '系统提示' && typeof out.text === 'string' && out.text.trim() !== '') {
                    newTexts.push(out.text);
                }
            }
            // 即使这一行没产出（未知类型/重复消息），也把游标推过去，避免每次重扫。
            if (!wrote || produced.length > 0) this.maxLedgerLine = lineNo;
        }
        const woken = [];
        if (newTexts.length > 0 && this.trash.size > 0) {
            const wakeAt = this.now();
            for (const text of newTexts) {
                try { woken.push(...this._wakeSleepingByText(text, { at: wakeAt, trigger: '线索', by: text })); }
                catch (error) { this.log('warn', 'memory-box trash wake failed: ' + String(error?.message ?? error)); }
            }
        }
        return { added, ...(woken.length > 0 ? { woken } : {}) };
    }

    _mapLedgerRecord(rec, lineNo, ctx) {
        const atMs = Date.parse(rec.at ?? '');
        if (!Number.isFinite(atMs)) return [];
        const at = iso(atMs);
        const p = partsOf(atMs);
        const chatId = typeof rec.chatId === 'string' ? rec.chatId : '';
        const isPrivate = chatId.startsWith('private:');
        const out = [];
        const eventIdOf = episodeId => (typeof episodeId === 'string' && episodeId !== '' ? 'ev-' + episodeId : undefined);
        const ensureEvent = (episodeId, kind = 'chat') => {
            const id = eventIdOf(episodeId);
            if (id === undefined) return;
            if (this.events.has(id) || out.some(r => r.type === 'event.opened' && r.id === id)) return;
            out.push({
                v: MEMORY_BOX_VERSION, type: 'event.opened', id, episodeId, chatId, kind,
                at, atMs, localTime: p.local,
                shortName: '', what: '', whoPresent: isPrivate ? ['用户', '助手'] : [],
                about: [], hot: false, private: false, auto: true,
            });
        };
        const rawId = 'raw-l' + lineNo;
        const pushRaw = (opts) => {
            out.push({
                v: MEMORY_BOX_VERSION, type: 'raw.received', id: rawId, at, atMs, localTime: p.local, chatId,
                speaker: opts.speaker, certainty: opts.certainty, name: opts.name,
                text: safeText(opts.text ?? '', MAX_TEXT),
                ...(opts.eventId ? { eventId: opts.eventId } : {}),
                ...(opts.extra ?? {}),
                ref: { ledgerLine: lineNo, ledgerType: rec.type, ...(opts.ref ?? {}) },
            });
        };
        switch (rec.type) {
            case 'episode.opened': {
                ensureEvent(rec.episodeId, rec.kind ?? 'chat');
                const inbound = rec.inbound && typeof rec.inbound === 'object' ? rec.inbound : undefined;
                if (inbound !== undefined) {
                    const msg = String(inbound.messageId ?? '');
                    const key = chatId + '\n' + msg;
                    if (msg === '' || !this.seenMessages.has(key)) {
                        const isAdmin = inbound.role === 'admin' || isPrivate;
                        const speaker = isAdmin ? '你' : '别人';
                        pushRaw({
                            speaker, certainty: speaker === '你' ? '亲口' : '他人原话',
                            name: speaker === '你' ? '用户' : (cleanLine(inbound.nickname, 40) || '别人'),
                            text: inbound.text, eventId: eventIdOf(rec.episodeId),
                            ref: { episodeId: rec.episodeId, messageId: msg },
                        });
                    }
                }
                return out;
            }
            case 'response.received': {
                const msg = String(rec.messageId ?? '');
                const key = chatId + '\n' + msg;
                if (msg !== '' && (ctx.episodeInboundKeys.has(key) || this.seenMessages.has(key))) return out;
                ensureEvent(rec.episodeId);
                pushRaw({
                    speaker: '你', certainty: '亲口', name: '用户', text: rec.text,
                    eventId: eventIdOf(rec.episodeId), ref: { episodeId: rec.episodeId, messageId: msg },
                });
                return out;
            }
            case 'inbound.received': {
                const msg = String(rec.messageId ?? '');
                const key = chatId + '\n' + msg;
                if (msg !== '' && this.seenMessages.has(key)) return out;
                ensureEvent(rec.episodeId);
                pushRaw({
                    speaker: '你', certainty: '亲口', name: '用户', text: rec.text,
                    eventId: eventIdOf(rec.episodeId), ref: { episodeId: rec.episodeId, messageId: msg },
                    extra: { steered: rec.steered === true },
                });
                return out;
            }
            case 'expression.sent': {
                ensureEvent(rec.episodeId);
                const notice = rec.notice === true;
                const text = typeof rec.text === 'string' && rec.text.trim() !== ''
                    ? rec.text
                    : '[没有文字的消息' + (rec.images > 0 ? '，图 ' + rec.images + ' 张' : '') + ']';
                pushRaw({
                    speaker: notice ? '系统' : '我', certainty: notice ? '系统提示' : '原话', name: notice ? '系统' : '助手',
                    text, eventId: eventIdOf(rec.episodeId),
                    ref: { episodeId: rec.episodeId, messageId: String(rec.messageId ?? '') },
                    extra: { messageId: String(rec.messageId ?? ''), notice, ...(rec.images > 0 ? { images: rec.images } : {}) },
                });
                return out;
            }
            case 'feeling.recorded': {
                ensureEvent(rec.episodeId);
                const names = Array.isArray(rec.feelings) ? rec.feelings.map(f => `${f?.name ?? '?'}${Number.isFinite(f?.intensity) ? ' ' + f.intensity : ''}`).join('、') : '';
                const text = '（感受）' + names + (typeof rec.why === 'string' && rec.why !== '' ? '：' + rec.why : '');
                pushRaw({
                    speaker: '我', certainty: '感受', name: '助手', text, eventId: eventIdOf(rec.episodeId),
                    ref: { episodeId: rec.episodeId, feelingWhy: rec.why ?? '' },
                    extra: { feelingNames: names, ...(rec.why ? { why: rec.why } : {}), ...(rec.meta ? { meta: rec.meta } : {}), ...(rec.urge ? { urge: rec.urge } : {}), ...(rec.compound ? { compound: rec.compound } : {}) },
                });
                return out;
            }
            case 'gate.decided': {
                ensureEvent(rec.episodeId);
                ctx.gateEpisode.set('gate:' + rec.id, eventIdOf(rec.episodeId));
                pushRaw({
                    speaker: '我', certainty: '推断', name: '助手', eventId: eventIdOf(rec.episodeId), gateId: rec.id,
                    text: `（判断小账 ${rec.id}）选「${rec.choice}」，把握 ${rec.confidence}：${rec.why}`,
                    ref: { episodeId: rec.episodeId },
                });
                return out;
            }
            case 'gate.reviewed': {
                const eventId = ctx.gateEpisode.get('gate:' + rec.id);
                const text = `（对账 ${rec.id}）${rec.verdict}：${rec.note}`;
                pushRaw({ speaker: '我', certainty: '对账', name: '助手', text, ...(eventId ? { eventId } : {}), gateId: rec.id, ref: {} });
                return out;
            }
            case 'lookout.predicted': {
                ensureEvent(rec.episodeId);
                ctx.lookEpisode.set('lookout:' + rec.id, eventIdOf(rec.episodeId));
                const paths = Array.isArray(rec.outlooks) ? rec.outlooks.map(o => `${o.path}（${o.likelihood}：${o.why}）`).join('；') : '';
                pushRaw({
                    speaker: '我', certainty: '推断', name: '助手', eventId: eventIdOf(rec.episodeId), lookoutId: rec.id,
                    text: `（瞭望 ${rec.id}）眼前：${rec.situation ?? ''}；预判：${paths}${rec.decision ? '；打算：' + rec.decision : ''}`,
                    ref: { episodeId: rec.episodeId },
                });
                return out;
            }
            case 'lookout.reviewed': {
                const eventId = ctx.lookEpisode.get('lookout:' + rec.id);
                const text = `（瞭望对账 ${rec.id}）${rec.verdict}：${rec.note}${rec.lesson ? '；学到：' + rec.lesson : ''}`;
                pushRaw({ speaker: '我', certainty: '对账', name: '助手', text, ...(eventId ? { eventId } : {}), lookoutId: rec.id, ref: {} });
                return out;
            }
            default:
                return out;
        }
    }

    // ------------------------------------------------------------ 账况

    stats(now = this.now()) {
        const bySpeaker = { 你: 0, 我: 0, 别人: 0, 系统: 0 };
        for (const r of this.raws.values()) bySpeaker[r.speaker] = (bySpeaker[r.speaker] ?? 0) + 1;
        const byBox = { [BOX_NEAR]: 0, [BOX_HOT]: 0, [BOX_COLD]: 0, [BOX_PRIVATE]: 0, [BOX_TRASH]: 0 };
        for (const ev of this.events.values()) byBox[this.boxOfEvent(ev, now)] += 1;
        const conclusions = { total: this.conclusions.size, 有效: 0, 待核对: 0, 已取代: 0 };
        for (const c of this.conclusions.values()) conclusions[c.status] += 1;
        let trashSleeping = 0;
        let trashAwake = 0;
        for (const t of this.trash.values()) {
            if (this._trashStateOf(t.ref, now) === 'awake') trashAwake += 1;
            else trashSleeping += 1;
        }
        return {
            ok: true,
            shadow: true,
            file: this.file,
            raws: this.raws.size,
            bySpeaker,
            events: this.events.size,
            eventsByBox: byBox,
            conclusions,
            notes: this.notes.size,
            trash: { total: this.trash.size, sleeping: trashSleeping, awake: trashAwake },
            recalls: this.recallCount,
            ledgerLinesSynced: this.maxLedgerLine,
        };
    }
}

function serializedEmpty(rec) {
    return rec.shortName === '' && rec.what === '' && rec.whoPresent.length === 0 && rec.about.length === 0;
}

export function memoryBoxPathsFromWorkspace(workspacePath) {
    const dir = path.join(workspacePath, 'memory-box');
    return { dir, file: path.join(dir, 'box.jsonl') };
}
