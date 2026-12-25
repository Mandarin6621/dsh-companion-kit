/**
 * 心跳/定时回合的公共小部件（2026-12-22，修补草案 H1/H2/H5）。
 *
 * - DND 状态读写：与 tools/proactive.cjs 共用同一个 state/proactive.json。
 * - 硬闸门判定：定时回合在 DND 期间一律静音；状态缺失/损坏按静音优先。
 * - 心跳小账本：每次定时醒来记一条（发出去 / 选择沉默 / 被 DND 拦下 / 出错）。
 * - 审计：拿固定时刻表对照，分清「到点没醒」和「醒了选择沉默」。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Shanghai';
export const HEARTBEAT_SLOTS = ['00:30', '09:30', '11:30', '13:30', '15:30', '17:30', '19:30', '21:30', '23:30'];
export const DIARY_SLOT = '23:20';
const SLOT_TOLERANCE_MINUTES = 20;

function partsOf(now) {
    const fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map(x => [x.type, x.value]));
    return {
        localDate: `${p.year}-${p.month}-${p.day}`,
        localTime: `${p.hour}:${p.minute}`,
        local: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`,
        minutes: Number(p.hour) * 60 + Number(p.minute),
    };
}

export function resolveProactiveStateFile(workspacePath, configured) {
    if (typeof configured === 'string' && configured.trim() !== '') return configured;
    if (typeof workspacePath === 'string' && workspacePath !== '') {
        return path.resolve(workspacePath, '..', 'qq-setup', 'state', 'proactive.json');
    }
    return '';
}

/**
 * 读取 DND 状态给硬闸门用。
 * 文件不存在、读不了、JSON 坏了、dndUntil 是坏值 → active:true（静音优先），corrupt:true。
 * @returns {{active:boolean, corrupt:boolean, missing:boolean, dndUntil:string|null, dndReason:string, error?:string}}
 */
export function readDndGate(file, now = Date.now()) {
    if (typeof file !== 'string' || file === '') {
        return { active: true, corrupt: true, missing: true, dndUntil: null, dndReason: '', error: 'no proactive state file configured' };
    }
    let raw;
    try {
        raw = fs.readFileSync(file, 'utf8');
    }
    catch (error) {
        const missing = error && error.code === 'ENOENT';
        return { active: true, corrupt: true, missing: !!missing, dndUntil: null, dndReason: '', error: String(error?.message ?? error) };
    }
    let state;
    try {
        state = JSON.parse(raw);
    }
    catch (error) {
        return { active: true, corrupt: true, missing: false, dndUntil: null, dndReason: '', error: 'invalid JSON: ' + String(error?.message ?? error) };
    }
    if (!state || typeof state !== 'object') {
        return { active: true, corrupt: true, missing: false, dndUntil: null, dndReason: '', error: 'proactive state is not an object' };
    }
    if (state.dndUntil === null || state.dndUntil === undefined || state.dndUntil === '') {
        return { active: false, corrupt: false, missing: false, dndUntil: null, dndReason: '', };
    }
    const until = typeof state.dndUntil === 'number' ? state.dndUntil : Date.parse(String(state.dndUntil));
    if (!Number.isFinite(until)) {
        return { active: true, corrupt: true, missing: false, dndUntil: null, dndReason: '', error: 'invalid dndUntil value' };
    }
    const active = until > now;
    return { active, corrupt: false, missing: false, dndUntil: new Date(until).toISOString(), dndReason: String(state.dndReason ?? ''), };
}

/** 读主动消息状态（保留 sends 历史原样）；给 /dnd 用。 */
function loadProactiveForWrite(file) {
    try {
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!s || typeof s !== 'object') throw new Error('not an object');
        if (!Array.isArray(s.sends)) s.sends = [];
        return s;
    }
    catch {
        return { version: 1, sends: [], dndUntil: null, dndReason: null };
    }
}

function saveProactive(file, state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}

function formatLocal(ms) {
    const p = partsOf(ms);
    return `${p.localDate} ${p.localTime}`;
}

/**
 * H5 /dnd 指令的核心：与 proactive.cjs 共用同一个状态文件与格式。
 * @param {string} file proactive.json 路径
 * @param {string} arg /dnd 后面的参数
 * @param {number} [now]
 * @returns {{ok:boolean, text:string}}
 */
export function applyDndCommand(file, arg, now = Date.now()) {
    const raw = typeof arg === 'string' ? arg.trim() : '';
    if (file === '') return { ok: false, text: '没配好免打扰状态文件路径，这次没记上。' };
    if (raw === '' || raw.toLowerCase() === 'status') {
        const gate = readDndGate(file, now);
        if (gate.corrupt) return { ok: false, text: '免打扰状态文件读不到或坏了；为防吵你，定时心跳会先按静音处理。要恢复可以发 /dnd off，或直接叫我。' };
        if (!gate.active) return { ok: true, text: '现在没有开免打扰（DND 关着），定时心跳和日记通知照常由我自己掂量。' };
        return { ok: true, text: `免打扰开着，到 ${formatLocal(Date.parse(gate.dndUntil))} 为止${gate.dndReason ? '（' + gate.dndReason + '）' : ''}。这段时间定时心跳、提醒和日记通知都不会出声；你直接来找我，我还是会回。` };
    }
    const state = loadProactiveForWrite(file);
    if (/^(off|resume|取消|解除|恢复)$/i.test(raw)) {
        state.dndUntil = null;
        state.dndReason = null;
        saveProactive(file, state);
        return { ok: true, text: '好，免打扰解除了。定时心跳和提醒恢复，我想找你的时候再出声。' };
    }
    const m = /^(\d+(?:\.\d+)?)\s*([\s\S]*)$/.exec(raw);
    if (!m) return { ok: false, text: '用法：/dnd 10 想静静（小时数 1–720，可带原因）｜/dnd status｜/dnd off' };
    const hours = Number(m[1]);
    if (!Number.isFinite(hours) || hours < 1 || hours > 720) {
        return { ok: false, text: '小时数要在 1 到 720 之间，例如 /dnd 10 想静静。' };
    }
    const reason = m[2].trim().slice(0, 160);
    const until = now + hours * 3600000;
    state.dndUntil = new Date(until).toISOString();
    state.dndReason = reason;
    saveProactive(file, state);
    return { ok: true, text: `好，接下来 ${m[1]} 小时不主动出声（到 ${formatLocal(until)}${reason ? '，' + reason : ''}）。定时心跳、提醒和日记通知都会被拦下；你来找我我照常回。想提前解除就发 /dnd off。` };
}

/**
 * 从调度壳（reminders_json）里取出每条提醒自己的提示词；拿不到就退回原文。
 * 2026-12-25 修：以前在整段文字里找「自由心跳」，可每日自检的提示词里会同时提到
 * 「自由心跳」「每日日记」「每日自检」这几个任务名，于是整趟自检被误判成心跳。
 * 现在只认每条提醒自己开头的标题（【…】），不认正文里顺嘴提到的任务名。
 */
function scheduledReminderBodies(text) {
    const out = [];
    const re = /"reminder_prompt"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        try {
            const body = JSON.parse('"' + m[1] + '"');
            if (typeof body === 'string' && body.trim() !== '') out.push(body);
        }
        catch { /* 转义坏了就跳过这一条，交给下面的兜底 */ }
    }
    return out;
}

/** 认一条提醒自己的标题；有【…】标题的只看标题，裸文本才看开头。 */
function scheduledTaskKindOf(body) {
    const s = String(body).replace(/^\s+/, '');
    const head = /^【([^】\n]{1,60})】/u.exec(s);
    if (head) {
        // 标题格式是「任务名｜给谁看/说明」，只看竖线前的任务名，不拿后面的说明文字判。
        const title = head[1].split(/[｜|]/u)[0];
        if (/自由心跳/u.test(title)) return { taskType: 'heartbeat', taskLabel: '自由心跳' };
        if (/每日日记|成长记录、自我复盘/u.test(title)) return { taskType: 'diary', taskLabel: '每日日记' };
        if (/提醒|约定/u.test(title)) return { taskType: 'reminder', taskLabel: '提醒' };
        return null; // 有正式标题但不是心跳/日记/提醒的，按其他定时算，绝不拿正文猜
    }
    // 没有【…】标题的裸文本（旧单测、简单提醒）：只认开头，避免正文里提到别的任务名就串台。
    if (/^(?:[^·・\n]{1,24}[·・])?自由心跳/u.test(s)) return { taskType: 'heartbeat', taskLabel: '自由心跳' };
    if (/^(?:[^·・\n]{1,24}[·・])?每日日记/u.test(s)) return { taskType: 'diary', taskLabel: '每日日记' };
    if (/^(?:提醒|约定)/u.test(s)) return { taskType: 'reminder', taskLabel: '提醒' };
    return null;
}

/** 按定时任务的提示词认出它是哪类醒来。 */
export function classifyScheduledPrompt(text) {
    const t = typeof text === 'string' ? text : '';
    const bodies = scheduledReminderBodies(t);
    const candidates = bodies.length ? bodies : [t];
    const kinds = candidates.map(scheduledTaskKindOf);
    // 一次批量里若有真心跳，整轮按心跳算；否则依次认日记、提醒。
    for (const wanted of ['heartbeat', 'diary', 'reminder']) {
        const hit = kinds.find(k => k && k.taskType === wanted);
        if (hit) return hit;
    }
    return { taskType: 'scheduled', taskLabel: '其他定时' };
}

/** 心跳小账本：一行一条醒来记录，只追加。 */
export class HeartbeatLedger {
    constructor(options) {
        this.dir = options.dir;
        this.file = path.join(this.dir, 'history.jsonl');
        this.log = options.log ?? (() => {});
    }

    append(record) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            fs.appendFileSync(this.file, JSON.stringify(record) + '\n', 'utf8');
            return true;
        }
        catch (error) {
            this.log('warn', 'heartbeat ledger append failed (' + String(error?.message ?? error) + ')');
            return false;
        }
    }
}

export function readHeartbeatRecords(file) {
    const out = [];
    try {
        if (!fs.existsSync(file)) return out;
        for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const rec = JSON.parse(line);
                if (rec && typeof rec === 'object') out.push(rec);
            }
            catch { /* skip corrupt line */ }
        }
    }
    catch { /* missing = no records */ }
    return out;
}

function addDaysLocal(localDate, delta) {
    const [y, m, d] = localDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * 审计：按固定时刻表对照记录。只读、只报事实；不算「主动率」。
 * @param {any[]} records
 * @param {{now?:number, days?:number}} options
 */
export function auditHeartbeat(records, options = {}) {
    const now = typeof options.now === 'number' ? options.now : Date.now();
    const days = Math.max(1, Math.min(60, Number.isFinite(options.days) ? Math.floor(options.days) : 7));
    const today = partsOf(now).localDate;
    const dates = [];
    for (let i = days - 1; i >= 0; i--) dates.push(addDaysLocal(today, -i));
    const dateSet = new Set(dates);
    const normalized = [];
    for (const r of Array.isArray(records) ? records : []) {
        if (!r || typeof r !== 'object') continue;
        const at = Date.parse(r.at);
        const p = partsOf(Number.isFinite(at) ? at : (r.atMs ?? NaN));
        if (!Number.isFinite(at) && !Number.isFinite(r.atMs)) continue;
        normalized.push({ ...r, _date: partsOf(r.atMs ?? at).localDate, _minutes: partsOf(r.atMs ?? at).minutes, _ms: r.atMs ?? at });
    }
    const dayReports = [];
    const totals = { expected: 0, recorded: 0, sent: 0, silent: 0, blocked: 0, error: 0, missing: 0, otherRecorded: 0 };
    for (const date of dates) {
        const dayRecords = normalized.filter(r => r._date === date);
        const used = new Set();
        const slots = [];
        const expectedSlots = [...HEARTBEAT_SLOTS.map(t => ({ time: t, taskType: 'heartbeat', label: '自由心跳' })), { time: DIARY_SLOT, taskType: 'diary', label: '每日日记' }];
        for (const slot of expectedSlots) {
            const [h, m] = slot.time.split(':').map(Number);
            const slotMin = h * 60 + m;
            let best = -1;
            let bestDiff = Infinity;
            for (let i = 0; i < dayRecords.length; i++) {
                if (used.has(i)) continue;
                const r = dayRecords[i];
                const typeOk = r.taskType === slot.taskType || (slot.taskType === 'heartbeat' && r.taskType === 'heartbeat');
                if (!typeOk) continue;
                const diff = Math.abs(r._minutes - slotMin);
                if (diff <= SLOT_TOLERANCE_MINUTES && diff < bestDiff) { best = i; bestDiff = diff; }
            }
            if (best === -1) {
                slots.push({ ...slot, status: 'missing' });
                totals.missing += 1;
            }
            else {
                used.add(best);
                const r = dayRecords[best];
                const status = String(r.result ?? 'unknown');
                slots.push({ ...slot, status, record: r });
                if (status === 'sent') totals.sent += 1;
                else if (status === 'silent') totals.silent += 1;
                else if (status === 'blocked_dnd') totals.blocked += 1;
                else totals.error += 1;
                totals.recorded += 1;
            }
            totals.expected += 1;
        }
        const otherRecorded = dayRecords.filter((_, i) => !used.has(i)).length;
        totals.otherRecorded += otherRecorded;
        dayReports.push({ date, slots, otherRecorded });
    }
    return { days, dates, totals, dayReports };
}

export function formatHeartbeatAudit(report) {
    const lines = [];
    lines.push(`心跳小账本审计（最近 ${report.days} 天）`);
    for (const d of report.dayReports) {
        const c = { sent: 0, silent: 0, blocked_dnd: 0, missing: 0, error: 0 };
        for (const s of d.slots) {
            if (s.status === 'missing') c.missing += 1;
            else if (s.status === 'sent') c.sent += 1;
            else if (s.status === 'silent') c.silent += 1;
            else if (s.status === 'blocked_dnd') c.blocked_dnd += 1;
            else c.error += 1;
        }
        lines.push(`${d.date}：该醒 ${d.slots.length} 次，有记录 ${d.slots.length - c.missing} 次（发出 ${c.sent}、选择沉默 ${c.silent}、被 DND 拦 ${c.blocked_dnd}、出错 ${c.error}），到点没醒 ${c.missing} 次${d.otherRecorded ? '，其他定时记录 ' + d.otherRecorded + ' 条' : ''}。`);
        for (const s of d.slots) {
            if (s.status === 'missing') { lines.push(`  · ${s.time} ${s.label}：无记录（可能到点没醒）`); continue; }
            const r = s.record;
            const detail = s.status === 'sent' ? `发出，消息编号 ${Array.isArray(r.messageIds) && r.messageIds.length ? r.messageIds.join('、') : '（无编号）'}${Array.isArray(r.mood) && r.mood.length ? '；当时冒头：' + r.mood.join('、') : ''}`
                : s.status === 'silent' ? '选择沉默'
                : s.status === 'blocked_dnd' ? '被 DND 硬闸拦下'
                : s.status === 'error' ? '回合出错' : s.status;
            lines.push(`  · ${s.time} ${s.label}：${detail}`);
        }
    }
    const t = report.totals;
    lines.push(`合计：应醒 ${t.expected} 次，有记录 ${t.recorded} 次，发出 ${t.sent}、沉默 ${t.silent}、被拦 ${t.blocked}、出错 ${t.error}，到点没醒 ${t.missing} 次。`);
    lines.push('（这本账只给我自己照镜子：沉默和被拦都不是失职，不统计「主动率」。）');
    return lines.join('\n');
}
