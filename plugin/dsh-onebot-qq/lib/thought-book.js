/**
 * 念头本 v0（2026-12-25 凌晨，用户拍板「可以，那就做」）。
 *
 * 给「我自己冒出来、没人问的念头」一个留下来的地方：
 *  - 只记带钩的念头（想跟用户说的、替他惦记的、卡着没想通的、有点来气的），不抄思维流水；
 *  - 只由我亲手记（qq_thought action=记），不自动抓取；
 *  - 一个只追加的本地小账本 thoughts/book.jsonl：记下、说过了、放凉了都是往后面添一笔，旧的不改写；
 *  - 自由心跳醒来或平常回合，只要还有没说也没放凉的念头，就在系统提示里带一小条（最多最新 5 条）；
 *  - 不考核条数、不催着清空，空着也正常；本模块自己不自动改情绪数值。
 *  - 2026-12-25 起：哪个念头真拨动了情绪，照实用 qq_feel 记，并把 source 标成「想到的」——情绪系统按轻分量收
 *    （分量减半、基础半衰期减半，不升敏感度、不进慢层底色、不联动身体）。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
const MAX_TEXT = 500;
export const THOUGHT_STATUSES = ['open', 'spoken', 'faded'];

const STATUS_ALIAS = {
    open: 'open', '开着': 'open', '开着的': 'open', '未说': 'open', '没说': 'open',
    spoken: 'spoken', '说过了': 'spoken', '说过': 'spoken', '已说': 'spoken',
    faded: 'faded', '放凉': 'faded', '放凉的': 'faded', '凉了': 'faded',
    all: 'all', '全部': 'all', '都看': 'all',
};

function partsOf(ms) {
    const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

function formatLocal(ms) {
    const p = partsOf(ms);
    return `${p.y}-${p.mo}-${p.d} ${p.h}:${p.mi}`;
}

function relativeAge(ms, now) {
    const diff = Math.max(0, now - ms);
    const min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return `${min} 分钟前`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} 小时前`;
    return `${Math.floor(hr / 24)} 天前`;
}

function cleanText(value, max) {
    return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function stringList(value, maxItems, maxLen) {
    const arr = Array.isArray(value) ? value : (typeof value === 'string' && value.trim() !== '' ? value.split(/[、,，\s]+/) : []);
    const out = [];
    for (const item of arr) {
        const s = cleanText(item, maxLen);
        if (s !== '' && !out.includes(s)) out.push(s);
        if (out.length >= maxItems) break;
    }
    return out;
}

export function thoughtBookPathsFromWorkspace(workspacePath) {
    if (typeof workspacePath !== 'string' || workspacePath === '') return { dir: '', file: '' };
    const dir = path.join(workspacePath, 'thoughts');
    return { dir, file: path.join(dir, 'book.jsonl') };
}

export function normalizeThoughtStatus(value, fallback = 'open') {
    if (value === undefined || value === null || value === '') return fallback;
    const key = String(value).trim();
    return STATUS_ALIAS[key] ?? STATUS_ALIAS[key.toLowerCase()] ?? null;
}

export class ThoughtBook {
    /**
     * @param {{dir?:string, file?:string, log?:(level:string,msg:string)=>void}} options
     */
    constructor(options = {}) {
        this.dir = options.dir || (options.file ? path.dirname(options.file) : '');
        this.file = options.file || (this.dir ? path.join(this.dir, 'book.jsonl') : '');
        this.log = options.log ?? (() => {});
    }

    _readEvents() {
        if (!this.file) return [];
        let raw;
        try { raw = fs.readFileSync(this.file, 'utf8'); }
        catch (error) {
            if (error && error.code === 'ENOENT') return [];
            this.log('warn', 'thought-book read failed: ' + String(error?.message ?? error));
            return [];
        }
        const events = [];
        for (const line of raw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const rec = JSON.parse(line);
                if (rec && typeof rec === 'object' && typeof rec.type === 'string') events.push(rec);
            }
            catch { /* skip a corrupt line, keep the rest of the book readable */ }
        }
        return events;
    }

    _append(record) {
        if (!this.file) throw new Error('念头本路径没配好，这次没记上');
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8');
    }

    /** 把只追加的事件折成目前的念头（保留最早的原话与时间，状态取最后一次标记）。 */
    _all() {
        const map = new Map();
        for (const e of this._readEvents()) {
            if (e.type === 'thought' && typeof e.id === 'string' && e.id !== '' && typeof e.text === 'string') {
                if (map.has(e.id)) continue;
                const atMs = Date.parse(String(e.at ?? ''));
                map.set(e.id, {
                    id: e.id,
                    at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : String(e.at ?? ''),
                    atMs: Number.isFinite(atMs) ? atMs : null,
                    text: e.text,
                    want: typeof e.want === 'string' && e.want !== '' ? e.want : '先搁着',
                    moods: Array.isArray(e.moods) ? e.moods.filter(x => typeof x === 'string') : [],
                    about: Array.isArray(e.about) ? e.about.filter(x => typeof x === 'string') : [],
                    origin: typeof e.origin === 'string' ? e.origin : '',
                    status: 'open',
                    statusAt: null,
                    statusNote: '',
                });
            }
            else if (e.type === 'spoken' || e.type === 'faded') {
                const t = map.get(e.id);
                if (!t) continue;
                t.status = e.type;
                t.statusAt = typeof e.at === 'string' ? e.at : null;
                t.statusNote = typeof e.note === 'string' ? e.note : '';
            }
        }
        return map;
    }

    /** 看一条念头（找不到返回 undefined）。 */
    get(id) {
        const key = cleanText(id, 80);
        if (key === '') return undefined;
        return this._all().get(key);
    }

    /**
     * 翻本子：默认只返回还开着的（没说也没放凉），最新的在前。
     * @param {{status?:string, limit?:number}} [options]
     */
    list(options = {}) {
        const wanted = normalizeThoughtStatus(options.status, 'open');
        if (wanted === null) throw new Error('status 只能是：open（开着的）/ spoken（说过的）/ faded（放凉的）/ all（全部）');
        const limit = Math.max(1, Math.min(50, Number.isFinite(Number(options.limit)) ? Math.floor(Number(options.limit)) : 20));
        let items = [...this._all().values()];
        if (wanted !== 'all') items = items.filter(t => t.status === wanted);
        items.sort((a, b) => (b.atMs ?? 0) - (a.atMs ?? 0));
        return items.slice(0, limit).map(t => ({ ...t }));
    }

    /** 记下一条念头（只追加）。 */
    add(input = {}, now = Date.now()) {
        const text = cleanText(input.text, MAX_TEXT);
        if (text === '') throw new Error('念头得有一句话，不能空着');
        const at = new Date(now).toISOString();
        const events = this._readEvents();
        const p = partsOf(now);
        const base = `th-${p.y}${p.mo}${p.d}-${p.h}${p.mi}${p.s}`;
        let seq = 0;
        for (const e of events) {
            if (e.type === 'thought' && typeof e.id === 'string' && e.id.startsWith(base + '-')) {
                const n = Number(e.id.slice(base.length + 1));
                if (Number.isFinite(n) && n > seq) seq = n;
            }
        }
        const id = `${base}-${String(seq + 1).padStart(2, '0')}`;
        const want = cleanText(input.want, 20) || '先搁着';
        const record = {
            type: 'thought',
            id,
            at,
            text,
            want,
            moods: stringList(input.moods, 6, 12),
            about: stringList(input.about, 8, 20),
            origin: cleanText(input.origin, 160),
        };
        this._append(record);
        return { ok: true, thought: { ...record, atMs: now, status: 'open', statusAt: null, statusNote: '' } };
    }

    /** 说过了 / 放凉了：往账本后面添一笔状态，不改原话。 */
    setStatus(id, status, note = '', now = Date.now()) {
        const key = cleanText(id, 80);
        const normalized = normalizeThoughtStatus(status, '');
        if (normalized !== 'spoken' && normalized !== 'faded') throw new Error('状态只能标成 spoken（说过了）或 faded（放凉了）');
        const existing = this.get(key);
        if (!existing) throw new Error('没找到这条念头：' + (key === '' ? '（没给编号）' : key));
        const record = { type: normalized, id: key, at: new Date(now).toISOString(), note: cleanText(note, 300) };
        this._append(record);
        return {
            ok: true,
            already: existing.status === normalized,
            thought: { ...existing, status: normalized, statusAt: record.at, statusNote: record.note },
        };
    }

    markSpoken(id, note = '', now = Date.now()) { return this.setStatus(id, 'spoken', note, now); }
    fade(id, note = '', now = Date.now()) { return this.setStatus(id, 'faded', note, now); }

    /** 简单账况（自查/测试用）。 */
    summary() {
        const items = [...this._all().values()];
        return {
            open: items.filter(t => t.status === 'open').length,
            spoken: items.filter(t => t.status === 'spoken').length,
            faded: items.filter(t => t.status === 'faded').length,
            total: items.length,
        };
    }

    /**
     * 系统提示小条：只在手头有还开着的念头时出现；最多列最新 5 条，原文太长只露前半。
     * 口吻是「我自己搁着的念头」，不是任务清单。
     */
    renderPrompt(now = Date.now()) {
        const all = [...this._all().values()].filter(t => t.status === 'open')
            .sort((a, b) => (b.atMs ?? 0) - (a.atMs ?? 0));
        if (all.length === 0) return '';
        const shown = all.slice(0, 5);
        const lines = ['【念头本·我自己搁着的念头（不是任务）】'];
        lines.push('下面是我之前亲手记下、还没说也没放凉的，最新在前：');
        for (const t of shown) {
            const snippet = t.text.length > 160 ? t.text.slice(0, 160) + '…' : t.text;
            lines.push(`- ${t.id}｜${snippet.replace(/\n/g, ' ')}`);
            const bits = [];
            if (t.atMs !== null) bits.push(`${formatLocal(t.atMs)}（${relativeAge(t.atMs, now)}）记的`);
            bits.push(`那时候想：${t.want}`);
            if (t.moods.length) bits.push(`当时心情：${t.moods.join('、')}`);
            if (t.about.length) bits.push(`跟什么有关：${t.about.join('、')}`);
            if (t.origin) bits.push(`来由：${t.origin}`);
            lines.push('  ' + bits.join('；'));
        }
        if (all.length > shown.length) lines.push(`还有 ${all.length - shown.length} 条开着的没列，想看用 qq_thought action=翻。`);
        lines.push('看哪条此刻还跳着、真想说，就自己起头跟用户说，不用等他先问；说完 action=说过了 id=…，没感觉就放着或 action=放凉 id=…。');
        lines.push('不考核条数，也别为了显得有主见硬拿旧念头凑话。哪个念头真拨动了情绪，可照实用 qq_feel 记一笔，把 source 填成「想到的」——念头来路分量减半、落得快，不升敏感度、不进慢层、不联动身体；念头本自己不会自动改情绪数值，别拿它凑情绪。');
        return lines.join('\n');
    }
}
