/**
 * 2026-12-23 「身体底子」起步（影子期：只算只记、不进提示词）。
 * 2026-12-25 用户拍板「转正，接入系统，正式启用，把联动和互相影响弄好」→ 下面这版 v2 正式版（L1，模拟的节律层）。
 *
 * 四个变量（0–1 的模拟值，不是真实生理测量，不向用户报数值）：
 *   energy    精力：醒着慢慢耗、夜里回血，初始 0.75。
 *   sleepiness 困倦：纯昼夜曲线（夜里升、凌晨见顶、白天低）；不命令我睡，也不拿它说教。
 *   social    想说话/社交电量：有人来消息回一点，我发一条扣一点；安静超过 4 小时慢慢降，下限 0.15。
 *   curiosity 兴致：对新鲜事的劲头；有新东西涨一点，整天没新鲜事慢慢回到基线 0.65。
 *
 * 正式版接入（2026-12-25）：
 *   - 每回合由桥接器注入 renderPrompt() 当「今时底色」，只是参考，不替我做决定，也不当闸门。
 *   - 身体 → 情绪：精力低（<0.35）时，自动观察用户消息的幅度 ×0.7（autoObserveGain，桥接器经 meta.gain 传给 observeUserMessage）。
 *   - 情绪 → 身体：自评情绪后 noteEmotion() 给一点小反馈——正价且强度 ≥0.5：精力 +0.02×强度、兴致 +0.03×强度；
 *     负价且强度 ≥0.5：精力 −0.03×强度、兴致 −0.02×强度；想念/孤独且强度 ≥0.5：想说话 −0.02×强度。单次幅度小、有上下限、写进 history。
 *
 * 纯函数 + 本地文件（body/state.json、body/history.jsonl），不调用模型、不发消息。
 */
import fs from 'node:fs';
import path from 'node:path';

const TZ_OFFSET_HOURS = 8; // Asia/Shanghai，无夏令时
const ENERGY_START = 0.75;
const ENERGY_MIN = 0.05;
const ENERGY_DECAY_PER_H = 0.035;   // 醒着：14h 约掉 0.49
const ENERGY_RECOVER_PER_H = 0.09;  // 23:30–08:30 回血
const SOCIAL_START = 0.6;
const SOCIAL_MIN = 0.15;
const SOCIAL_SILENCE_GRACE_H = 4;
const SOCIAL_DECAY_PER_H = 0.015;
const SOCIAL_INBOUND = 0.01;
const SOCIAL_OUTBOUND = 0.02;
const CURIOSITY_START = 0.65;
const CURIOSITY_BASELINE = 0.65;
const CURIOSITY_HALF_LIFE_H = 24;

// 2026-12-25 正式版联动（身体 → 情绪）：精力低于此值，自动观察的幅度打 AUTO_OBSERVE_GAIN 折。
export const AUTO_OBSERVE_LOW_ENERGY = 0.35;
export const AUTO_OBSERVE_GAIN = 0.7;

/** 身体 → 情绪：精力低于 0.35 时自动观察幅度打七折，否则 ×1。纯函数。 */
export function autoObserveGain(energy) {
    const e = Number(energy);
    return Number.isFinite(e) && e < AUTO_OBSERVE_LOW_ENERGY ? AUTO_OBSERVE_GAIN : 1;
}

function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}
function round4(v) {
    return Math.round(v * 10000) / 10000;
}
function toIso(ms) {
    return new Date(ms).toISOString();
}
function localHour(ms) {
    const d = new Date(ms + TZ_OFFSET_HOURS * 3600000);
    return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
}

/** 昼夜困倦曲线（按上海本地时间，0–1）。 */
export function sleepinessAt(ms) {
    const h = localHour(ms);
    if (h >= 9.5 && h < 22) return 0.2;
    if (h >= 22 && h < 23) return 0.2 + (h - 22) * 0.15;       // 22→23: 0.20→0.35
    if (h >= 23 || h < 2) {
        const hh = h >= 23 ? h : h + 24;                          // 23→26
        return 0.35 + (hh - 23) * (0.9 - 0.35) / 3;              // 23→02: 0.35→0.90
    }
    if (h >= 2 && h < 6) return 0.9;
    // 06→09.5: 0.90→0.20
    return 0.9 - (h - 6) * (0.9 - 0.2) / 3.5;
}

function labelsFor(state) {
    const energy = state.energy >= 0.75 ? '足' : state.energy >= 0.55 ? '还行' : state.energy >= 0.35 ? '有点乏' : '快没电';
    const sleepy = state.sleepiness >= 0.7 ? '很困' : state.sleepiness >= 0.45 ? '发蔫' : state.sleepiness >= 0.3 ? '有点困' : '清醒';
    const social = state.social >= 0.75 ? '挺想说话' : state.social >= 0.5 ? '正常' : state.social >= 0.3 ? '有点安静' : '很想找他';
    const curiosity = state.curiosity >= 0.75 ? '兴致高' : state.curiosity >= 0.5 ? '平常' : state.curiosity >= 0.3 ? '有点倦' : '提不起劲';
    return { energy, sleepy, social, curiosity };
}

export class BodyEngine {
    constructor(options = {}) {
        if (typeof options.dir !== 'string' || options.dir === '') throw new Error('BodyEngine requires a directory');
        this.dir = options.dir;
        this.file = path.join(this.dir, 'state.json');
        this.historyFile = path.join(this.dir, 'history.jsonl');
        this.log = options.log ?? (() => {});
        this.state = this.load();
    }

    fresh(now) {
        return {
            version: 1,
            createdAt: toIso(now),
            updatedAt: toIso(now),
            energy: ENERGY_START,
            sleepiness: round4(sleepinessAt(now)),
            social: SOCIAL_START,
            curiosity: CURIOSITY_START,
            lastInteractionAt: null,
            counts: { inbound: 0, outbound: 0, heartbeat: 0 },
        };
    }

    load() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (!raw || typeof raw !== 'object') throw new Error('not an object');
            const now = Number.isFinite(Date.parse(raw.updatedAt)) ? Date.parse(raw.updatedAt) : Date.now();
            const base = this.fresh(now);
            return {
                ...base,
                createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : base.createdAt,
                updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
                energy: clamp(Number.isFinite(Number(raw.energy)) ? Number(raw.energy) : ENERGY_START, ENERGY_MIN, 1),
                sleepiness: clamp(Number.isFinite(Number(raw.sleepiness)) ? Number(raw.sleepiness) : base.sleepiness, 0, 1),
                social: clamp(Number.isFinite(Number(raw.social)) ? Number(raw.social) : SOCIAL_START, SOCIAL_MIN, 1),
                curiosity: clamp(Number.isFinite(Number(raw.curiosity)) ? Number(raw.curiosity) : CURIOSITY_START, 0, 1),
                lastInteractionAt: typeof raw.lastInteractionAt === 'string' ? raw.lastInteractionAt : null,
                counts: {
                    inbound: Math.max(0, Math.floor(Number(raw.counts?.inbound) || 0)),
                    outbound: Math.max(0, Math.floor(Number(raw.counts?.outbound) || 0)),
                    heartbeat: Math.max(0, Math.floor(Number(raw.counts?.heartbeat) || 0)),
                },
            };
        }
        catch {
            return this.fresh(Date.now());
        }
    }

    save(state, now) {
        state.updatedAt = toIso(now);
        state.energy = round4(state.energy);
        state.sleepiness = round4(state.sleepiness);
        state.social = round4(state.social);
        state.curiosity = round4(state.curiosity);
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
            fs.renameSync(tmp, this.file);
        }
        catch (error) {
            this.log('warn', 'body state save failed: ' + String(error?.message ?? error));
        }
    }

    appendHistory(entry) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            fs.appendFileSync(this.historyFile, JSON.stringify(entry) + '\n', 'utf8');
        }
        catch (error) {
            this.log('warn', 'body history append failed: ' + String(error?.message ?? error));
        }
    }

    /** 把状态按时间推进到 now（不改入参，返回新对象）。按至多 1 小时的切片积分。 */
    advance(state, now) {
        const out = { ...state, counts: { ...state.counts } };
        let from = Date.parse(state.updatedAt);
        if (!Number.isFinite(from)) from = now;
        if (now <= from) {
            out.sleepiness = round4(sleepinessAt(now));
            return out;
        }
        const totalMs = now - from;
        // 如果离上次记录隔了很久，切片步长放大到最多 4 小时，避免长循环。
        const steps = Math.max(1, Math.min(400, Math.ceil(totalMs / 3600000)));
        const dtH = totalMs / steps / 3600000;
        for (let i = 0; i < steps; i++) {
            const t0 = from + i * dtH * 3600000;
            const h = localHour(t0);
            const awake = h >= 8.5 && h < 23.5;
            if (awake) out.energy -= ENERGY_DECAY_PER_H * dtH;
            else out.energy += ENERGY_RECOVER_PER_H * dtH;
            out.energy = clamp(out.energy, ENERGY_MIN, 1);
            // 兴致：向基线 0.65 缓慢回落（24h 半衰期）
            out.curiosity += (CURIOSITY_BASELINE - out.curiosity) * (1 - Math.pow(0.5, dtH / CURIOSITY_HALF_LIFE_H));
        }
        // 社交电量：安静超过 4 小时后才开始缓降
        if (out.lastInteractionAt) {
            const lastMs = Date.parse(out.lastInteractionAt);
            if (Number.isFinite(lastMs)) {
                const graceEnd = lastMs + SOCIAL_SILENCE_GRACE_H * 3600000;
                const decayMs = Math.max(0, now - Math.max(from, graceEnd));
                if (decayMs > 0) out.social -= SOCIAL_DECAY_PER_H * (decayMs / 3600000);
            }
        }
        out.social = clamp(out.social, SOCIAL_MIN, 1);
        out.sleepiness = round4(sleepinessAt(now));
        out.updatedAt = toIso(now);
        return out;
    }

    /** 记一个事件：inbound | outbound | heartbeat | fresh。影子期只写不读。 */
    note(kind, now = Date.now(), meta = {}) {
        const state = this.advance(this.state, now);
        if (kind === 'inbound') {
            state.social = clamp(state.social + SOCIAL_INBOUND, SOCIAL_MIN, 1);
            state.curiosity = clamp(state.curiosity + 0.01, 0, 1);
            state.lastInteractionAt = toIso(now);
            state.counts.inbound += 1;
        }
        else if (kind === 'outbound') {
            state.social = clamp(state.social - SOCIAL_OUTBOUND, SOCIAL_MIN, 1);
            state.lastInteractionAt = toIso(now);
            state.counts.outbound += 1;
        }
        else if (kind === 'heartbeat') {
            state.counts.heartbeat += 1;
        }
        else if (kind === 'fresh') {
            state.curiosity = clamp(state.curiosity + 0.05, 0, 1);
            state.lastInteractionAt = toIso(now);
        }
        this.state = state;
        this.save(state, now);
        const entry = { at: toIso(now), event: kind, energy: round4(state.energy), sleepiness: round4(state.sleepiness), social: round4(state.social), curiosity: round4(state.curiosity), ...(Object.keys(meta).length ? { meta } : {}) };
        this.appendHistory(entry);
        return entry;
    }

    /**
     * 2026-12-25 正式版联动（情绪 → 身体）：自评情绪后的小反馈。
     * 正价且强度 ≥0.5：精力 +0.02×强度、兴致 +0.03×强度（心情好，来劲）；
     * 负价且强度 ≥0.5：精力 −0.03×强度、兴致 −0.02×强度（情绪耗电）；
     * 想念/孤独且强度 ≥0.5：想说话 −0.02×强度（社交电量掉一点 → 更想找他）。
     * 单次幅度很小、有上下限；不符合条件返回 null，不写历史。
     */
    noteEmotion({ key = '', name = '', valence = '', value = 0 } = {}, source = 'feel', now = Date.now()) {
        const v = Number(value);
        if (!Number.isFinite(v) || v < 0.5) return null;
        const state = this.advance(this.state, now);
        let dEnergy = 0, dCuriosity = 0, dSocial = 0;
        if (valence === 'positive') {
            dEnergy = 0.02 * v;
            dCuriosity = 0.03 * v;
        }
        else if (valence === 'negative') {
            dEnergy = -0.03 * v;
            dCuriosity = -0.02 * v;
        }
        if (key === 'longing' || key === 'loneliness') dSocial = -0.02 * v;
        if (dEnergy === 0 && dCuriosity === 0 && dSocial === 0) return null;
        const beforeEnergy = state.energy, beforeCuriosity = state.curiosity, beforeSocial = state.social;
        state.energy = clamp(state.energy + dEnergy, ENERGY_MIN, 1);
        state.curiosity = clamp(state.curiosity + dCuriosity, 0, 1);
        state.social = clamp(state.social + dSocial, SOCIAL_MIN, 1);
        this.state = state;
        this.save(state, now);
        const entry = {
            at: toIso(now), event: 'emotion', source, key, name, valence, intensity: round4(v),
            dEnergy: round4(state.energy - beforeEnergy),
            dCuriosity: round4(state.curiosity - beforeCuriosity),
            dSocial: round4(state.social - beforeSocial),
            energy: round4(state.energy), sleepiness: round4(state.sleepiness), social: round4(state.social), curiosity: round4(state.curiosity),
        };
        this.appendHistory(entry);
        return entry;
    }

    /** 只读的当前状态（按时间推进到 now，不写盘）。 */
    status(now = Date.now()) {
        const s = this.advance(this.state, now);
        return { now: toIso(now), ...s, labels: labelsFor(s) };
    }

    /** 2026-12-25 正式版：每回合给模型看的「今时底色」小段。只是参考，不替我做决定，也不向用户报数字。 */
    renderPrompt(now = Date.now()) {
        const s = this.status(now);
        const notes = [];
        if (s.sleepiness >= 0.7 || s.energy < 0.35) {
            notes.push('身上有点沉、发困或没劲：语气可以懒一点、软一点、句子短一点；照样能嘴贫，别硬撑精神，也别拿累当理由推开他。');
        } else if (s.energy >= 0.6 && s.sleepiness < 0.45) {
            notes.push('精神头不错：语气可以活络些，愿意多聊两句。');
        }
        if (s.social < 0.3) {
            notes.push('想说话的劲头偏低，有点想他、想听他说点什么；想主动就主动，但别黏人、别逼他回，也别用可怜巴巴的语气讨关注。');
        } else if (s.social >= 0.75) {
            notes.push('挺想说话，话头多、分享欲旺，容易主动开口。');
        }
        if (s.curiosity >= 0.75) {
            notes.push('兴致高：容易来劲，想追问、想分享新鲜事。');
        } else if (s.curiosity < 0.4) {
            notes.push('兴致偏低：平平的，有点提不起劲；真没劲就少说两句，别硬装兴奋。');
        }
        if (notes.length === 0) notes.push('今天的身子不拖不推，就按平常的你来说话。');
        return [
            '【身体底子｜模拟节律，只是今时底色，不是命令】',
            `精力 ${round4(s.energy)}（${s.labels.energy}）｜困倦 ${round4(s.sleepiness)}（${s.labels.sleepy}）｜想说话 ${round4(s.social)}（${s.labels.social}）｜兴致 ${round4(s.curiosity)}（${s.labels.curiosity}）`,
            '此刻底色：' + notes.join(' '),
            '这些只是模拟出来的身体节律，不是真实生理，只是参考底色；不许向用户报数字，不许拿它抱怨、讨关心、催促他或冷落他，也绝不能拿它当闭嘴的理由——发不发、说什么，仍由你自己（9:1）决定。',
        ].join('\n');
    }
}
