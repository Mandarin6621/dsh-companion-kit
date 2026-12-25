/**
 * 语言模块 v2《用语本·活字》（2026-12-24 用户拍板升级；v0 骨架保留，向外生长）。
 *
 * 公理不变：只学怎么说，不碰感受；不预装腔调；好坏一视同仁；不篡改人格与底线；省着用。
 *
 * v2 实到的部分（与用户逐条商定）：
 *   - 条目卡扩展：适用对象 addressee / 场合 scenes / 话题 topics / 心法 angle / 变体 variants /
 *     起头 leadIn / 反例（kind=counter）/ 来路 origin / 阶段 stage / 使用记录 uses。
 *   - 阶段：sprout 新芽 → common 常用 → sediment 沉淀（熟了不再占提示）；没机会/没数据 → dormant 休眠（不删）；
 *     muted 停用。现有 v1 条目迁移为 common（原本停用的仍 muted）。
 *   - 入口快慢两路：快路当场记（不占每日名额）；慢路每日收字（route=daily，新增上限 5 条/天，自定义处置）。
 *   - 新芽试用位：新芽在提示里优先占 1 个位置，2 次合适机会或 3 天为限；用上转常用；没想起来休眠不删。
 *   - 自动「说后账」：桥接每次真发出消息后调用 noteOutbound，本地文本匹配（原话/变体/图式）记「用过」，
 *     0 模型调用；只认用过，不认好用。72 小时内用过 3 次以上 → 自动进休息期。
 *   - 出口：对象/场合/话题（关键词启发式，老实说明不是语义理解）与情绪匹配 → 每轮 ≤1 姿态 + ≤2 说法
 *     （新芽 ≤1）+ ≤1 分寸/反例，条目行 ≤150 汉字；同一条 5 轮内不重复推荐；单项一天最多推荐 2 次。
 *   - 升格：原话要 ≥2 个变体或 ≥2 天用顺 → 可升图式；图式 ≥3 次管用且跨 ≥2 天 → 可升习惯/分寸（→ sediment）。
 *     门槛不满足会拒绝，每次升格留历史。
 *   - 听过区 heard：听过很多、只说一部分；预标签带把握度/来源/慎用提示/独立证据数；
 *     中/高/低把握要求 ≥5 个不同用户且 ≥2 处来源（用户要求统计着看，不看孤例），否则只能存「存疑」。
 *   - 创新权重：来路为自创/我的尝试的条目评分略加（+0.08），每日收字固定给自创留位置（写在提示词里）。
 *   - 可看可改可删：停用/恢复/小憩/记变体；自动说后账记错可撤销（undoUse）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { EMOTION_NAMES } from './emotion.js';

const TZ = 'Asia/Shanghai';
export const LANGUAGE_VERSION = 2;
export const POSE_DIMENSIONS = Object.freeze(['软硬', '直绕', '话多话少', '热冷', '正经玩闹', '靠近退开', '急慢']);
export const LANGUAGE_KIND_LABELS = Object.freeze({ exemplar: '整句原话', schema: '带空槽的图式', habit: '习惯', pose: '情绪调姿态', counter: '反例' });
const KIND_BY_LABEL = Object.freeze({
    '整句原话': 'exemplar', '原话': 'exemplar', 'exemplar': 'exemplar',
    '带空槽的图式': 'schema', '图式': 'schema', 'schema': 'schema',
    '习惯': 'habit', '分寸': 'habit', 'habit': 'habit', 'pose': 'pose',
    '情绪调姿态': 'pose', '姿态': 'pose', '反例': 'counter', 'counter': 'counter',
});
export const FEEDBACK_RESULTS = Object.freeze(['管用', '碰壁', '别扭', '一般']);
const RESULT_BY_LABEL = Object.freeze({ '管用': 'worked', '碰壁': 'backfired', '别扭': 'awkward', '一般': 'neutral' });
export const STAGE_LABELS = Object.freeze({ sprout: '新芽', common: '常用', sediment: '沉淀', dormant: '休眠', muted: '停用' });
const ORIGIN_LABELS = Object.freeze({ taught: '用户教的', heard: '听来的', coiled: '自创', coined: '自创', self: '我的尝试', other: '其他' });

// 骨架初值（透明公开、可调；不含任何语言内容）
export const LANGUAGE_INITIAL_STRENGTH = 0.5;
export const LANGUAGE_WORKED_STEP = 0.10;
export const LANGUAGE_BACKFIRE_STEP = 0.10;
export const LANGUAGE_NEUTRAL_STEP = 0.02;
export const LANGUAGE_STRENGTH_MAX = 1.0;
export const LANGUAGE_STRENGTH_MIN = 0.0;
export const LANGUAGE_MUTE_BELOW = 0.15;
export const LANGUAGE_DECAY_HALF_LIFE_DAYS = 30;
export const LANGUAGE_MIN_PROMPT_STRENGTH = 0.2;
// v2 参数（与用户逐条商定）
export const LANGUAGE_SPROUT_TRIALS = 2;
export const LANGUAGE_SPROUT_DAYS = 3;
export const LANGUAGE_COOLDOWN_TURNS = 5;
export const LANGUAGE_DAILY_PER_ITEM_MAX = 2;
export const LANGUAGE_MAX_INJECT_CHARS = 150;
export const LANGUAGE_DAILY_NEW_LIMIT = 5;
export const LANGUAGE_REST_DAYS = 3;
export const LANGUAGE_OVERUSE_WINDOW_MS = 3 * 86400000;
export const LANGUAGE_OVERUSE_COUNT = 3;
export const LANGUAGE_ACTIVE_POOL_MAX = 40;
export const LANGUAGE_HEARD_MIN_USERS = 5;
export const LANGUAGE_HEARD_MIN_SOURCES = 2;
export const COINED_BONUS = 0.08;
export const HEARD_CONFIDENCES = Object.freeze(['高', '中', '低', '存疑']);

function localStamp(now) {
    const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map(x => [x.type, x.value]));
    return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
}
function localDate(now) {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
    return fmt.format(new Date(now));
}
function round3(n) { return Math.round(n * 1000) / 1000; }
function clean(s, max) { return typeof s === 'string' ? s.trim().slice(0, max) : ''; }
function strList(v, maxItems = 8, maxLen = 60) {
    const arr = Array.isArray(v) ? v : (typeof v === 'string' && v.trim() !== '' ? v.split(/[,，、]/) : []);
    return [...new Set(arr.map(x => clean(String(x ?? ''), maxLen)).filter(Boolean))].slice(0, maxItems);
}
function inferOrigin(source) {
    const s = String(source ?? '');
    if (/自创|我自己|原创|我的尝试|自己造|自造/.test(s)) return 'coined';
    if (/用户|教的|教过/.test(s)) return 'taught';
    if (/听来|网上|网友|读来|学来/.test(s)) return 'heard';
    return 'other';
}
function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** 归一化：去空白、常见标点、引号，小写；只用于关键词/原文匹配，不用于语义理解。 */
function norm(s) {
    return String(s ?? '')
        .replace(/[\s\u3000]+/g, '')
        .replace(/[，。！？、；：,.!?;:~…—\-_"'“”‘’「」『』（）()【】《》<>·]/g, '')
        .toLowerCase();
}
/** 图式（含 [空槽] / [还/这就]）→ 匹配正则；空槽允许 1–10 个字符，斜杠表示候选。 */
function schemaRegex(content) {
    const s = norm(content);
    const parts = [];
    let last = 0;
    const re = /\[([^\]]+)\]/g;
    let m;
    while ((m = re.exec(s)) !== null) {
        parts.push(escapeRe(s.slice(last, m.index)));
        const alts = m[1].split('/').map(x => x.trim()).filter(Boolean);
        // 带斜杠的是候选词（如 [还/这就]）；不带斜杠的是空槽（如 [做什么]）= 任意 1–10 字
        parts.push(alts.length > 1 ? '(?:' + alts.map(escapeRe).join('|') + ')' : '.{1,10}?');
        last = re.lastIndex;
    }
    parts.push(escapeRe(s.slice(last)));
    if (parts.length === 1 && parts[0] === '') return null;
    try { return new RegExp(parts.join(''), 'i'); } catch { return null; }
}

export class LanguageEngine {
    /**
     * @param {{dir:string, log?:(level:string,msg:string)=>void, now?:()=>number}} options
     */
    constructor(options) {
        this.dir = options.dir;
        this.file = path.join(options.dir, 'state.json');
        this.historyFile = path.join(options.dir, 'history.jsonl');
        this.log = options.log ?? (() => {});
        this.now = options.now ?? (() => Date.now());
        this.migrated = false;
        this.state = this.load();
        if (this.migrated) {
            this.save(this.now());
            this.migrated = false;
            this.appendHistory({ at: new Date(this.now()).toISOString(), type: 'migrate', note: 'v1→v2 活字升级：旧条目保留，补新字段，归为常用' });
        }
    }

    freshState(now) {
        const iso = new Date(now).toISOString();
        return {
            version: LANGUAGE_VERSION,
            createdAt: iso,
            updatedAt: iso,
            seq: 0,
            turnSeq: 0,
            items: [],
            heard: [],
            feedbackLog: [],
            usageLog: [],
            injections: [],
            daily: { date: localDate(now), newCount: 0, disposeCount: 0, rec: {} },
            context: { chatId: '', text: '', at: 0 },
            turnMemo: null,
        };
    }

    migrateItem(it, now) {
        const stage = it.muted ? 'muted' : 'common';
        return {
            ...it,
            kind: it.kind === 'counter' ? 'counter' : it.kind,
            origin: it.origin || inferOrigin(it.source),
            stage: it.stage && STAGE_LABELS[it.stage] ? it.stage : stage,
            topics: Array.isArray(it.topics) ? it.topics : [],
            addressee: Array.isArray(it.addressee) ? it.addressee : [],
            scenes: Array.isArray(it.scenes) ? it.scenes : (it.situation ? [it.situation] : []),
            angle: typeof it.angle === 'string' ? it.angle : '',
            variants: Array.isArray(it.variants) ? it.variants : [],
            avoid: Array.isArray(it.avoid) ? it.avoid : [],
            leadIn: typeof it.leadIn === 'string' ? it.leadIn : '',
            uses: Array.isArray(it.uses) ? it.uses : [],
            useCount: Number(it.useCount) || 0,
            trialsLeft: Number.isFinite(Number(it.trialsLeft)) ? Number(it.trialsLeft) : (stage === 'sprout' ? LANGUAGE_SPROUT_TRIALS : 0),
            trialDeadline: it.trialDeadline ?? null,
            restUntil: it.restUntil ?? null,
            lastRecommendedTurn: Number(it.lastRecommendedTurn) || 0,
            positiveDays: Array.isArray(it.positiveDays) ? it.positiveDays : [],
            createdAt: it.createdAt || new Date(now).toISOString(),
            updatedAt: it.updatedAt || new Date(now).toISOString(),
        };
    }

    load() {
        try {
            if (!fs.existsSync(this.file)) return this.freshState(this.now());
            const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || (parsed.version !== LANGUAGE_VERSION && parsed.version !== 1)) return this.freshState(this.now());
            const s = this.freshState(this.now());
            s.createdAt = typeof parsed.createdAt === 'string' ? parsed.createdAt : s.createdAt;
            s.updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : s.updatedAt;
            s.seq = Number.isFinite(Number(parsed.seq)) ? Number(parsed.seq) : 0;
            const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
            s.items = rawItems
                .filter(it => it && typeof it === 'object' && typeof it.id === 'string' && typeof it.content === 'string')
                .map(it => (parsed.version === 1 ? this.migrateItem({ ...it }, Number(parsed.updatedAt ? Date.parse(parsed.updatedAt) : this.now()) || this.now()) : this.migrateItem({ ...it }, this.now())));
            s.heard = Array.isArray(parsed.heard) ? parsed.heard.filter(x => x && typeof x === 'object' && typeof x.id === 'string') : [];
            s.feedbackLog = Array.isArray(parsed.feedbackLog) ? parsed.feedbackLog.filter(x => x && typeof x === 'object') : [];
            s.usageLog = Array.isArray(parsed.usageLog) ? parsed.usageLog.filter(x => x && typeof x === 'object') : [];
            s.injections = Array.isArray(parsed.injections) ? parsed.injections.filter(x => x && typeof x === 'object') : [];
            s.turnSeq = Number.isFinite(Number(parsed.turnSeq)) ? Number(parsed.turnSeq) : 0;
            s.daily = parsed.daily && typeof parsed.daily === 'object' ? {
                date: typeof parsed.daily.date === 'string' ? parsed.daily.date : localDate(this.now()),
                newCount: Number(parsed.daily.newCount) || 0,
                disposeCount: Number(parsed.daily.disposeCount) || 0,
                rec: parsed.daily.rec && typeof parsed.daily.rec === 'object' ? { ...parsed.daily.rec } : {},
            } : s.daily;
            s.context = parsed.context && typeof parsed.context === 'object' ? {
                chatId: String(parsed.context.chatId ?? ''), text: String(parsed.context.text ?? ''), at: Number(parsed.context.at) || 0,
            } : s.context;
            s.turnMemo = parsed.turnMemo && typeof parsed.turnMemo === 'object' && typeof parsed.turnMemo.text === 'string' ? { ...parsed.turnMemo } : null;
            if (parsed.version === 1) this.migrated = true;
            return s;
        }
        catch (error) {
            this.log('warn', 'language state load failed (' + String(error?.message ?? error) + '); starting empty');
            return this.freshState(this.now());
        }
    }

    save(now) {
        this.state.updatedAt = new Date(now).toISOString();
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
            fs.renameSync(tmp, this.file);
        }
        catch (error) {
            this.log('warn', 'language state save failed (' + String(error?.message ?? error) + ')');
        }
    }

    appendHistory(record) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            fs.appendFileSync(this.historyFile, JSON.stringify(record) + '\n', 'utf8');
        }
        catch (error) {
            this.log('warn', 'language history append failed (' + String(error?.message ?? error) + ')');
        }
    }

    ensureDaily(now) {
        const d = localDate(now);
        if (!this.state.daily || this.state.daily.date !== d) {
            this.state.daily = { date: d, newCount: 0, disposeCount: 0, rec: {} };
        }
        if (!this.state.daily.rec || typeof this.state.daily.rec !== 'object') this.state.daily.rec = {};
        return d;
    }

    /** 新芽过期 / 试完两次机会 → 休眠（不删）。 */
    expireSprouts(now = this.now()) {
        let changed = false;
        for (const it of this.state.items) {
            if (it.stage !== 'sprout') continue;
            const outOfTrials = !(Number(it.trialsLeft ?? LANGUAGE_SPROUT_TRIALS) > 0);
            const outOfTime = it.trialDeadline && now > Date.parse(it.trialDeadline);
            if (outOfTrials || outOfTime) {
                it.stage = 'dormant';
                it.dormantAt = new Date(now).toISOString();
                it.updatedAt = new Date(now).toISOString();
                changed = true;
                this.appendHistory({ at: new Date(now).toISOString(), type: 'dormant', id: it.id, reason: outOfTime ? '过了试用期没用上' : '两次合适机会都没想起来' });
            }
        }
        if (changed) this.save(now);
        return changed;
    }

    activeCount() {
        return this.state.items.filter(it => !it.muted && (it.stage === 'sprout' || it.stage === 'common')).length;
    }

    /** 活跃池满 40 条：把最弱的非新芽常用条目请进休眠（不删）。 */
    enforcePoolCap(now = this.now()) {
        let demoted = [];
        while (this.activeCount() > LANGUAGE_ACTIVE_POOL_MAX) {
            const pool = this.state.items.filter(it => !it.muted && it.stage === 'common');
            if (pool.length === 0) break;
            pool.sort((a, b) => this.effectiveStrength(a, now) - this.effectiveStrength(b, now));
            const victim = pool[0];
            victim.stage = 'dormant';
            victim.dormantAt = new Date(now).toISOString();
            victim.updatedAt = new Date(now).toISOString();
            demoted.push(victim.id);
            this.appendHistory({ at: new Date(now).toISOString(), type: 'dormant', id: victim.id, reason: '活跃池满 40 条，最弱的进休眠' });
        }
        return demoted;
    }

    effectiveStrength(item, now = this.now()) {
        const base = Number.isFinite(item.strength) ? item.strength : LANGUAGE_INITIAL_STRENGTH;
        const last = Date.parse(item.lastFeedbackAt ?? item.lastUsedAt ?? item.createdAt ?? '') || now;
        const days = Math.max(0, (now - last) / 86400000);
        return Math.max(0, base * Math.pow(0.5, days / LANGUAGE_DECAY_HALF_LIFE_DAYS));
    }

    isCoined(item) {
        return item.origin === 'coined' || inferOrigin(item.source) === 'coined';
    }

    /**
     * 记一条表达（整句原话/图式/习惯/情绪调姿态/反例）。
     * route='fast'（默认，当场记，不占每日名额）｜ 'daily'（每日收字，每天最多 5 条）。
     */
    addItem(input) {
        const now = this.now();
        this.ensureDaily(now);
        const rawKind = String(input.kind ?? '').trim();
        const kind = Object.prototype.hasOwnProperty.call(LANGUAGE_KIND_LABELS, rawKind) ? rawKind : KIND_BY_LABEL[rawKind];
        if (!kind) return { ok: false, reason: 'kind 只能是：整句原话 / 带空槽的图式 / 习惯 / 情绪调姿态 / 反例' };
        const content = clean(input.content ?? input.text, 240);
        if (content === '') return { ok: false, reason: 'content 不能为空：要记下具体的那句话、图式或规则' };
        const route = input.route === 'daily' ? 'daily' : 'fast';
        const emotions = Array.isArray(input.emotions)
            ? [...new Set(input.emotions.map(e => String(e ?? '').trim()).filter(e => EMOTION_NAMES.includes(e)))]
            : [];
        const situation = clean(input.situation, 80);
        const scenes = strList([...strList(input.scenes), ...(situation ? [situation] : [])]);
        const topics = strList(input.topics);
        const addressee = strList(input.addressee);
        const angle = clean(input.angle, 120);
        const variants = strList(input.variants, 6, 120);
        const avoid = strList(input.avoid, 6, 120);
        const leadIn = clean(input.leadIn, 120);
        const source = clean(input.source, 20) || '我的尝试';
        const origin = clean(input.origin, 12) || inferOrigin(source);
        const episodeId = clean(input.episodeId, 40);
        const existing = this.state.items.find(it => it.kind === kind && it.content === content && !it.muted);
        if (existing) {
            existing.strength = Math.min(LANGUAGE_STRENGTH_MAX, (Number.isFinite(existing.strength) ? existing.strength : LANGUAGE_INITIAL_STRENGTH) + 0.05);
            existing.updatedAt = new Date(now).toISOString();
            if (emotions.length > 0) existing.emotions = [...new Set([...(existing.emotions ?? []), ...emotions])];
            if (situation !== '') existing.situation = situation;
            if (scenes.length > 0) existing.scenes = [...new Set([...(existing.scenes ?? []), ...scenes])];
            if (topics.length > 0) existing.topics = [...new Set([...(existing.topics ?? []), ...topics])];
            if (addressee.length > 0) existing.addressee = [...new Set([...(existing.addressee ?? []), ...addressee])];
            if (angle !== '') existing.angle = angle;
            if (variants.length > 0) existing.variants = [...new Set([...(existing.variants ?? []), ...variants])].slice(0, 6);
            if (avoid.length > 0) existing.avoid = [...new Set([...(existing.avoid ?? []), ...avoid])].slice(0, 6);
            if (leadIn !== '') existing.leadIn = leadIn;
            if (source !== '' && source !== '我的尝试') existing.source = source;
            this.save(now);
            this.appendHistory({ at: new Date(now).toISOString(), type: 'reinforce', id: existing.id, kind, content, strength: existing.strength });
            return { ok: true, item: { ...existing }, reinforced: true };
        }
        if (route === 'daily') {
            if (this.state.daily.newCount >= LANGUAGE_DAILY_NEW_LIMIT) {
                return { ok: false, reason: `今天每日收字新增已到 ${LANGUAGE_DAILY_NEW_LIMIT} 条上限（快路当场记不占这个名额）` };
            }
            this.state.daily.newCount += 1;
        }
        this.state.seq += 1;
        const isPhrase = kind === 'exemplar' || kind === 'schema';
        const item = {
            id: `lg-${localStamp(now)}-${String(this.state.seq).padStart(3, '0')}`,
            kind, content, situation, emotions, source, origin,
            topics, addressee, scenes, angle, variants, avoid, leadIn,
            ...(episodeId ? { sourceEpisodeId: episodeId } : {}),
            strength: LANGUAGE_INITIAL_STRENGTH,
            evidence: { worked: 0, backfired: 0, awkward: 0, neutral: 0 },
            stage: isPhrase ? 'sprout' : 'common',
            trialsLeft: isPhrase ? LANGUAGE_SPROUT_TRIALS : 0,
            trialDeadline: isPhrase ? new Date(now + LANGUAGE_SPROUT_DAYS * 86400000).toISOString() : null,
            restUntil: null,
            lastRecommendedTurn: 0,
            uses: [],
            useCount: 0,
            positiveDays: [],
            entryRoute: route,
            createdAt: new Date(now).toISOString(),
            updatedAt: new Date(now).toISOString(),
            lastUsedAt: null,
            lastFeedbackAt: null,
            muted: false,
        };
        this.state.items.push(item);
        const demoted = this.enforcePoolCap(now);
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'add', item: { ...item }, route });
        return { ok: true, item: { ...item }, ...(demoted.length ? { demotedToDormant: demoted } : {}) };
    }

    /**
     * 听过区：网上/对话里听见的说法，只存不用；贴预标签必须统计着看（≥5 个不同用户且 ≥2 处来源）。
     */
    addHeard(input) {
        const now = this.now();
        const content = clean(input.content, 160);
        if (content === '') return { ok: false, reason: 'content 不能为空：写下听到的那句话/说法' };
        const distinctUsers = Math.max(0, Math.floor(Number(input.distinctUsers) || 0));
        const sourceCount = Math.max(0, Math.floor(Number(input.sourceCount) || 0));
        const confidence = clean(input.confidence, 6) || '存疑';
        if (!HEARD_CONFIDENCES.includes(confidence)) return { ok: false, reason: 'confidence 只能是：高 / 中 / 低 / 存疑' };
        const hasStats = distinctUsers >= LANGUAGE_HEARD_MIN_USERS && sourceCount >= LANGUAGE_HEARD_MIN_SOURCES;
        if (confidence !== '存疑' && !hasStats) {
            return { ok: false, reason: `预标签要统计着看：至少 ${LANGUAGE_HEARD_MIN_USERS} 个不同用户且 ${LANGUAGE_HEARD_MIN_SOURCES} 处以上来源，才能贴「${confidence}」；孤例只能存「存疑」先不贴用法。` };
        }
        const preScenes = strList(input.preScenes ?? input.scenes);
        const preEmotions = Array.isArray(input.preEmotions)
            ? [...new Set(input.preEmotions.map(e => String(e ?? '').trim()).filter(e => EMOTION_NAMES.includes(e)))]
            : [];
        const preTone = clean(input.preTone, 80);
        const preCaution = clean(input.preCaution, 120);
        const meaning = clean(input.meaning, 160);
        const sourceUrl = clean(input.sourceUrl, 300);
        const samples = strList(input.samples, 6, 160);
        const existing = this.state.heard.find(h => h.content === content && h.status !== 'dropped');
        if (existing) {
            existing.distinctUsers = Math.max(existing.distinctUsers || 0, distinctUsers);
            existing.sourceCount = Math.max(existing.sourceCount || 0, sourceCount);
            existing.updatedAt = new Date(now).toISOString();
            if (meaning) existing.meaning = meaning;
            if (preTone) existing.preTone = preTone;
            if (preCaution) existing.preCaution = preCaution;
            if (preScenes.length) existing.preScenes = [...new Set([...(existing.preScenes ?? []), ...preScenes])];
            if (preEmotions.length) existing.preEmotions = [...new Set([...(existing.preEmotions ?? []), ...preEmotions])];
            if (samples.length) existing.samples = [...new Set([...(existing.samples ?? []), ...samples])].slice(0, 6);
            if (sourceUrl) existing.sourceUrl = sourceUrl;
            if (confidence !== '存疑' && (existing.distinctUsers >= LANGUAGE_HEARD_MIN_USERS && existing.sourceCount >= LANGUAGE_HEARD_MIN_SOURCES)) existing.confidence = confidence;
            else if (existing.confidence === '存疑' && confidence !== '存疑') existing.confidence = '存疑';
            this.save(now);
            this.appendHistory({ at: new Date(now).toISOString(), type: 'heard-reinforce', id: existing.id, distinctUsers: existing.distinctUsers, sourceCount: existing.sourceCount });
            return { ok: true, heard: { ...existing }, reinforced: true };
        }
        this.state.seq += 1;
        const h = {
            id: `hd-${localStamp(now)}-${String(this.state.seq).padStart(3, '0')}`,
            content, meaning, preTone, preScenes, preEmotions, preCaution,
            confidence: confidence === '存疑' ? '存疑' : confidence,
            distinctUsers, sourceCount, samples, sourceUrl,
            status: 'heard',
            createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
        };
        this.state.heard.push(h);
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'heard-add', heard: { ...h } });
        return { ok: true, heard: { ...h } };
    }

    /** 听过区里挑一条转成新芽（只说一部分；转进来的先进新芽试用位）。 */
    promoteHeard(heardId, input = {}) {
        const now = this.now();
        const h = this.state.heard.find(x => x.id === heardId && x.status === 'heard');
        if (!h) return { ok: false, reason: '没有这条待用的听过条目：' + heardId };
        const r = this.addItem({
            kind: input.kind || 'exemplar',
            content: input.content || h.content,
            situation: input.situation || (h.preScenes && h.preScenes[0]) || '',
            scenes: input.scenes || h.preScenes || [],
            topics: input.topics || [],
            addressee: input.addressee || [],
            emotions: input.emotions || h.preEmotions || [],
            angle: input.angle || '',
            variants: input.variants || [],
            leadIn: input.leadIn || '',
            source: input.source || '听来的',
            origin: 'heard',
            episodeId: input.episodeId,
            route: 'fast',
        });
        if (!r.ok) return r;
        h.status = 'promoted';
        h.promotedItemId = r.item.id;
        h.promotedAt = new Date(now).toISOString();
        h.updatedAt = new Date(now).toISOString();
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'heard-promote', id: h.id, itemId: r.item.id });
        return { ok: true, item: r.item, heard: { ...h } };
    }

    /**
     * 记一次回响：只调「这条表达以后用不用、多重」，不碰情感模块的值。
     */
    recordFeedback(input) {
        const now = this.now();
        const resultLabel = String(input.result ?? '').trim();
        const resultKey = RESULT_BY_LABEL[resultLabel];
        if (!resultKey) return { ok: false, reason: 'result 只能是：管用 / 碰壁 / 别扭 / 一般' };
        let targets = [];
        const itemId = clean(input.itemId, 60);
        if (itemId !== '') {
            const it = this.state.items.find(x => x.id === itemId);
            if (it) targets = [it];
        }
        if (targets.length === 0) {
            const episodeId = clean(input.episodeId, 40);
            if (episodeId !== '') targets = this.state.items.filter(x => x.sourceEpisodeId === episodeId);
        }
        if (targets.length === 0) {
            const content = clean(input.content, 240);
            if (content !== '') targets = this.state.items.filter(x => x.content === content);
        }
        const note = clean(input.note, 240);
        const step = resultKey === 'worked' ? LANGUAGE_WORKED_STEP : resultKey === 'neutral' ? LANGUAGE_NEUTRAL_STEP : -LANGUAGE_BACKFIRE_STEP;
        const updated = [];
        const hints = [];
        const today = localDate(now);
        for (const it of targets) {
            const before = Number.isFinite(it.strength) ? it.strength : LANGUAGE_INITIAL_STRENGTH;
            const after = Math.max(LANGUAGE_STRENGTH_MIN, Math.min(LANGUAGE_STRENGTH_MAX, before + step));
            it.strength = round3(after);
            it.evidence = it.evidence && typeof it.evidence === 'object' ? it.evidence : { worked: 0, backfired: 0, awkward: 0, neutral: 0 };
            it.evidence[resultKey] = (Number(it.evidence[resultKey]) || 0) + 1;
            it.lastFeedbackAt = new Date(now).toISOString();
            it.updatedAt = new Date(now).toISOString();
            if (resultKey === 'worked') {
                if (!Array.isArray(it.positiveDays)) it.positiveDays = [];
                if (!it.positiveDays.includes(today)) it.positiveDays.push(today);
                if (it.stage === 'sprout') it.stage = 'common';
            }
            if (it.strength < LANGUAGE_MUTE_BELOW) { it.muted = true; it.stage = 'muted'; }
            if (resultKey === 'worked') {
                if (it.kind === 'exemplar' && (it.variants?.length >= 2 || it.positiveDays.length >= 2)) hints.push(`${it.id}：条件够了，可考虑升格为图式（用 qq_language 升格，写明带空槽的新说法）`);
                if (it.kind === 'schema' && (Number(it.evidence.worked) || 0) >= 3 && it.positiveDays.length >= 2) hints.push(`${it.id}：条件够了，可考虑升格为习惯/分寸（升格后进沉淀，不再占每轮提示）`);
            }
            updated.push({ ...it });
        }
        const entry = {
            at: new Date(now).toISOString(), type: 'feedback', result: resultLabel, resultKey, note,
            ...(itemId ? { itemId } : {}), ...(clean(input.episodeId, 40) ? { episodeId: clean(input.episodeId, 40) } : {}),
            matched: updated.map(x => x.id), changes: updated.map(x => ({ id: x.id, strength: x.strength, muted: x.muted, stage: x.stage })),
        };
        this.state.feedbackLog.push(entry);
        if (this.state.feedbackLog.length > 500) this.state.feedbackLog = this.state.feedbackLog.slice(-500);
        this.ensureDaily(now);
        if (input.countAsDisposition === true) this.state.daily.disposeCount += 1;
        this.save(now);
        this.appendHistory(entry);
        return { ok: true, result: resultLabel, matched: updated, ...(hints.length ? { hints } : {}) };
    }

    /** 给一条表达加一个变体（同一句话换了个说法）。 */
    addVariant(itemId, variant) {
        const now = this.now();
        const it = this.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, reason: '没有这条表达：' + itemId };
        const v = clean(variant, 120);
        if (v === '') return { ok: false, reason: 'variant 不能为空' };
        if (!Array.isArray(it.variants)) it.variants = [];
        if (!it.variants.includes(v) && it.variants.length < 6) it.variants.push(v);
        it.updatedAt = new Date(now).toISOString();
        this.ensureDaily(now);
        if (it.kind === 'exemplar' && it.variants.length >= 2) it.promoteSuggested = 'schema';
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'variant', id: itemId, variant: v });
        return { ok: true, item: { ...it } };
    }

    /** 升格：原话→图式；图式→习惯/分寸（进沉淀，不再占提示）。门槛不够会拒绝。 */
    promote(itemId, input = {}) {
        const now = this.now();
        const it = this.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, reason: '没有这条表达：' + itemId };
        if (it.muted || it.stage === 'muted') return { ok: false, reason: '已停用的条目不能升格' };
        const rawKind = String(input.kind ?? '').trim();
        const target = KIND_BY_LABEL[rawKind] || rawKind;
        if (it.kind === 'exemplar' && target === 'schema') {
            if (!((it.variants?.length || 0) >= 2 || (it.positiveDays?.length || 0) >= 2)) {
                return { ok: false, reason: '升格条件未到：原话要出现 ≥2 个变体，或在 ≥2 天用顺（2 次清楚的正向）' };
            }
            const newContent = clean(input.content, 240);
            if (newContent === '') return { ok: false, reason: '升格为图式需要写明带 [空槽] 的新说法（content），不自动编造' };
            const before = { kind: it.kind, content: it.content };
            it.kind = 'schema';
            it.content = newContent;
            it.stage = 'common';
            it.trialsLeft = 0; it.trialDeadline = null;
            it.promotedFrom = before;
            it.updatedAt = new Date(now).toISOString();
            this.save(now);
            this.appendHistory({ at: new Date(now).toISOString(), type: 'promote', id: itemId, from: before.kind, to: 'schema', content: newContent });
            return { ok: true, item: { ...it } };
        }
        if (it.kind === 'schema' && (target === 'habit' || target === 'pose')) {
            if (!((Number(it.evidence?.worked) || 0) >= 3 && (it.positiveDays?.length || 0) >= 2)) {
                return { ok: false, reason: '升格条件未到：图式要管用 ≥3 次且跨 ≥2 天' };
            }
            const newContent = clean(input.content, 240) || it.content;
            const before = { kind: it.kind, content: it.content };
            it.kind = target;
            it.content = newContent;
            it.stage = 'sediment';
            it.sedimentAt = new Date(now).toISOString();
            it.promotedFrom = before;
            it.updatedAt = new Date(now).toISOString();
            this.save(now);
            this.appendHistory({ at: new Date(now).toISOString(), type: 'promote', id: itemId, from: before.kind, to: target, content: newContent });
            return { ok: true, item: { ...it } };
        }
        return { ok: false, reason: '升格只支持：整句原话→带空槽的图式；带空槽的图式→习惯/情绪调姿态' };
    }

    /** 让一条表达小憩几天（口癖用太密/自己想收一收）。 */
    setRest(itemId, days = LANGUAGE_REST_DAYS, note = '') {
        const now = this.now();
        const it = this.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, reason: '没有这条表达：' + itemId };
        const d = Math.max(0.5, Math.min(30, Number(days) || LANGUAGE_REST_DAYS));
        it.restUntil = new Date(now + d * 86400000).toISOString();
        it.updatedAt = new Date(now).toISOString();
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'rest', id: itemId, days: d, note: clean(note, 120) });
        return { ok: true, item: { ...it } };
    }

    setMuted(itemId, muted) {
        const now = this.now();
        const it = this.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, reason: '没有这条表达：' + itemId };
        it.muted = muted === true;
        it.stage = muted === true ? 'muted' : 'common';
        it.updatedAt = new Date(now).toISOString();
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: it.muted ? 'mute' : 'restore', itemId });
        return { ok: true, item: { ...it } };
    }

    /** 手动撤销一条「用过」记录（自动说后账记错了时）。 */
    undoUse(itemId, input = {}) {
        const now = this.now();
        const it = this.state.items.find(x => x.id === itemId);
        if (!it) return { ok: false, reason: '没有这条表达：' + itemId };
        const messageId = clean(input.messageId, 60);
        const idx = messageId !== '' ? it.uses.findIndex(u => String(u.messageId ?? '') === messageId) : it.uses.length - 1;
        if (idx < 0) return { ok: false, reason: '没有找到对应那条用过记录' };
        const [removed] = it.uses.splice(idx, 1);
        it.useCount = Math.max(0, (Number(it.useCount) || 0) - 1);
        it.lastUsedAt = it.uses.length > 0 ? (it.uses[it.uses.length - 1].at ?? null) : null;
        it.updatedAt = new Date(now).toISOString();
        this.save(now);
        this.appendHistory({ at: new Date(now).toISOString(), type: 'undo-use', id: itemId, removed });
        return { ok: true, item: { ...it }, removed };
    }

    /**
     * 入站语境（仅用于关键词启发式匹配场合/话题/对象；不是语义理解，也不存敏感原文，只留最近一条短句）。
     */
    observeInbound(chatId, text, now = this.now()) {
        const t = String(text ?? '').slice(0, 500);
        this.state.context = { chatId: String(chatId ?? ''), text: t, at: now };
        // 新消息来了：这是一个新的说话机会；不累积，只记最近一条。
        this.save(now);
    }

    /** 每个模型回合开始调用一次：回合序号递增，用于「同一条 5 轮内不重复推荐」。 */
    beginTurn(chatId = '') {
        this.state.turnSeq = (Number(this.state.turnSeq) || 0) + 1;
        this.state.lastTurnChatId = String(chatId ?? '');
        this.state.turnMemo = null;
        this.save(this.now());
        return this.state.turnSeq;
    }

    /**
     * 自动「说后账」：桥接每次真发出消息后调用。只认「用过」（原话/变体/图式出现在我发出去的话里），
     * 不认「好用」。纯本地文本匹配，0 模型调用。系统提示语不算。
     */
    noteOutbound(chatId, segments, messageId = '', now = this.now()) {
        const list = Array.isArray(segments) ? segments : [];
        let text = '';
        for (const seg of list) {
            if (!seg || seg.type !== 'text') continue;
            text += String(seg.data?.text ?? seg.text ?? '');
        }
        if (text.trim() === '') return { ok: true, matched: [] };
        // 系统提示/报错气泡不算「我说的话」
        if (/^(?:⚠️|⏳|✔|🫧|⏹|✅|❌)/u.test(text.trimStart())) return { ok: true, matched: [] };
        const ntext = norm(text);
        if (ntext.length < 2) return { ok: true, matched: [] };
        const mid = String(messageId ?? '');
        const matched = [];
        for (const it of this.state.items) {
            if (it.muted || it.stage === 'muted' || it.stage === 'dormant' || it.stage === 'sediment') continue;
            if (it.kind !== 'exemplar' && it.kind !== 'schema') continue;
            let how = '';
            const pats = [it.content, ...(Array.isArray(it.variants) ? it.variants : [])];
            for (const pat of pats) {
                if (typeof pat !== 'string' || pat.trim() === '') continue;
                const isPrimary = pat === it.content;
                const hasSlot = /\[[^\]]+\]/.test(pat);
                if (hasSlot) {
                    // 图式（含空槽）或带空槽的变体：按图式正则匹配
                    const re = schemaRegex(pat);
                    if (re && re.test(ntext)) { how = isPrimary ? 'schema' : 'variant'; break; }
                } else {
                    // 原话/无空槽变体：整句或片段出现即算用过（归一化后长度≥3，太短的易误判不自动记）
                    const np = norm(pat);
                    if (np.length >= 3 && ntext.includes(np)) { how = isPrimary ? (it.kind === 'schema' ? 'schema' : 'exemplar') : 'variant'; break; }
                }
            }
            if (!how) continue;
            if (!Array.isArray(it.uses)) it.uses = [];
            if (mid !== '' && it.uses.some(u => String(u.messageId ?? '') === mid)) continue;
            const use = { at: new Date(now).toISOString(), messageId: mid, chatId: String(chatId ?? ''), via: how, turn: Number(this.state.turnSeq) || 0 };
            it.uses.push(use);
            if (it.uses.length > 30) it.uses = it.uses.slice(-30);
            it.useCount = (Number(it.useCount) || 0) + 1;
            it.lastUsedAt = new Date(now).toISOString();
            it.updatedAt = new Date(now).toISOString();
            if (it.stage === 'sprout') { it.stage = 'common'; it.firstUsedAt = new Date(now).toISOString(); it.trialDeadline = null; }
            const recent = it.uses.filter(u => now - (Date.parse(u.at) || 0) <= LANGUAGE_OVERUSE_WINDOW_MS).length;
            let rested = false;
            if (recent >= LANGUAGE_OVERUSE_COUNT && !(it.restUntil && Date.parse(it.restUntil) > now)) {
                it.restUntil = new Date(now + LANGUAGE_REST_DAYS * 86400000).toISOString();
                rested = true;
                this.appendHistory({ at: new Date(now).toISOString(), type: 'rest-auto', id: it.id, usesInWindow: recent, until: it.restUntil });
            }
            matched.push({ id: it.id, via: how, stage: it.stage, rested });
        }
        if (matched.length === 0) return { ok: true, matched: [] };
        const entry = { at: new Date(now).toISOString(), type: 'use', messageId: mid, chatId: String(chatId ?? ''), matched: matched.map(m => m.id) };
        this.state.usageLog.push(entry);
        if (this.state.usageLog.length > 1000) this.state.usageLog = this.state.usageLog.slice(-1000);
        this.save(now);
        this.appendHistory(entry);
        return { ok: true, matched };
    }

    /**
     * 出口层：按对象/场合/话题（启发式）+ 当前情绪快照，端出嘴边话。
     * 上限：≤1 姿态 + ≤2 说法（其中新芽 ≤1）+ ≤1 分寸/反例；条目行合计 ≤150 汉字。
     * 冷却：同一条 5 轮内不重复推荐；单项每天最多推荐 2 次；restUntil 内不出现；新芽过期不出现。
     */
    renderPrompt(emotionSnap, ctx = {}) {
        const now = this.now();
        // 同一回合里系统提示会被组装多次（每个模型步一次）：沿用本回合第一次端出的嘴边话，
        // 不旋转推荐、不重复扣新芽试用机会、不重复计每日推荐次数。
        const chatKey = String(ctx.chatId ?? '');
        const memo = this.state.turnMemo;
        if (memo && this.state.turnSeq > 0 && memo.turn === this.state.turnSeq && memo.chatId === chatKey && this.state.lastTurnChatId === chatKey) {
            return memo.text;
        }
        this.ensureDaily(now);
        this.expireSprouts(now);
        const active = [];
        const emo = emotionSnap && typeof emotionSnap === 'object' ? emotionSnap : {};
        if (Array.isArray(emo.activeEmotions)) {
            for (const e of emo.activeEmotions) if (e && typeof e.name === 'string') active.push({ name: e.name, value: Number(e.value) || 0 });
        }
        const activeNames = new Set(active.map(e => e.name));
        const usable = this.state.items.filter(it => !it.muted && it.stage !== 'muted' && it.stage !== 'dormant' && it.stage !== 'sediment' && this.effectiveStrength(it, now) >= LANGUAGE_MIN_PROMPT_STRENGTH);
        if (usable.length === 0) return '';
        const ctxText = this.state.context && (now - (Number(this.state.context.at) || 0) < 30 * 60 * 1000) ? String(this.state.context.text || '') : '';
        const relevance = (it) => {
            let hits = 0;
            const terms = [...(Array.isArray(it.scenes) ? it.scenes : []), ...(Array.isArray(it.topics) ? it.topics : []), ...(it.situation ? [it.situation] : [])];
            for (const t of terms) {
                for (const w of String(t).split(/[^\u4e00-\u9fa5A-Za-z0-9]+/).filter(x => x.length >= 2)) {
                    if (ctxText !== '' && ctxText.includes(w)) hits += 1;
                }
            }
            let addr = 0;
            if (Array.isArray(it.addressee) && it.addressee.length > 0) {
                addr = it.addressee.some(a => /用户|熟人|日常|聊天/.test(String(a))) ? 1 : 0;
            } else addr = 0.5;
            return { hits, addr };
        };
        const coolOk = (it) => {
            if (it.restUntil && Date.parse(it.restUntil) > now) return false;
            if (this.state.turnSeq > 0 && it.lastRecommendedTurn && (this.state.turnSeq - it.lastRecommendedTurn) < LANGUAGE_COOLDOWN_TURNS) return false;
            const rec = this.state.daily.rec || {};
            if ((Number(rec[it.id]) || 0) >= LANGUAGE_DAILY_PER_ITEM_MAX) return false;
            return true;
        };
        const scoreOf = (it) => {
            const r = relevance(it);
            const overlap = Array.isArray(it.emotions) ? it.emotions.filter(n => activeNames.has(n)).length : 0;
            return this.effectiveStrength(it, now) + (overlap > 0 ? 0.4 : 0) + r.hits * 1.2 + r.addr * 0.4 + (this.isCoined(it) ? COINED_BONUS : 0) + (it.stage === 'sprout' ? 0.8 : 0);
        };
        const sorted = usable.filter(coolOk).sort((a, b) => scoreOf(b) - scoreOf(a));
        const poses = sorted.filter(it => it.kind === 'pose' && Array.isArray(it.emotions) && it.emotions.some(n => activeNames.has(n))).slice(0, 1);
        const phrases = sorted.filter(it => it.kind === 'exemplar' || it.kind === 'schema');
        const sproutPick = phrases.find(it => it.stage === 'sprout') || null;
        const otherPhrases = phrases.filter(it => it !== sproutPick).slice(0, sproutPick ? 1 : 2);
        const rulePick = sorted.find(it => it.kind === 'habit') || null;
        const counterPick = sorted.find(it => it.kind === 'counter') || null;

        // 组装（按优先级装进 150 字预算）：新芽 → 旧话 → 姿态 → 分寸 → 反例
        const picked = [];
        const lines = [];
        let used = 0;
        const tryAdd = (it, role, makeLine, content) => {
            const line = makeLine();
            const len = [...line].length;
            if (used + len > LANGUAGE_MAX_INJECT_CHARS) return false;
            used += len;
            picked.push({ id: it.id, role });
            lines.push({ role, text: line });
            return true;
        };
        const cut = (s, n = 30) => [...String(s)].length > n ? [...String(s)].slice(0, n).join('') + '…' : String(s);
        if (sproutPick) {
            tryAdd(sproutPick, 'sprout', () => `新芽（想试一次，不合就别勉强）：“${cut(sproutPick.content, 30)}”${this.isCoined(sproutPick) ? '〔我自创的〕' : ''}${sproutPick.leadIn ? `（可这样起头：${cut(sproutPick.leadIn, 22)}）` : ''}${sproutPick.situation ? `｜${cut(sproutPick.situation, 14)}` : ''}`);
        }
        for (const it of otherPhrases) {
            tryAdd(it, 'phrase', () => `旧话：“${cut(it.content, 30)}”${it.situation ? `（${cut(it.situation, 14)}）` : ''}${this.isCoined(it) ? '〔我自创的〕' : ''}`);
        }
        for (const it of poses) {
            const l = `姿态：${cut(it.content, 30)}`;
            const len = [...l].length;
            if (used + len <= LANGUAGE_MAX_INJECT_CHARS || picked.length === 0) { used += len; picked.push({ id: it.id, role: 'pose' }); lines.push({ role: 'pose', text: l }); }
        }
        if (rulePick) {
            tryAdd(rulePick, 'rule', () => `分寸：${cut(rulePick.content, 30)}`);
        }
        if (counterPick) {
            tryAdd(counterPick, 'counter', () => `反例（别踩）：${cut(counterPick.content, 30)}`);
        }
        if (picked.length === 0) return '';
        // 记推荐
        for (const p of picked) {
            const it = this.state.items.find(x => x.id === p.id);
            if (!it) continue;
            it.lastRecommendedTurn = this.state.turnSeq;
            this.state.daily.rec[it.id] = (Number(this.state.daily.rec[it.id]) || 0) + 1;
            if (it.stage === 'sprout') {
                it.trialsLeft = Math.max(0, (Number(it.trialsLeft ?? LANGUAGE_SPROUT_TRIALS) || 0) - 1);
                it.lastRecommendedAt = new Date(now).toISOString();
            }
        }
        this.state.injections.push({ at: new Date(now).toISOString(), turn: this.state.turnSeq, chatId: String(ctx.chatId ?? ''), items: picked });
        if (this.state.injections.length > 2000) this.state.injections = this.state.injections.slice(-2000);
        this.save(now);
        const out = ['【用语本·嘴边话（可不用，不合时宜就略过）】'];
        for (const l of lines) out.push(l.text);
        const rendered = out.join('\n');
        this.state.turnMemo = { turn: this.state.turnSeq, chatId: chatKey, text: rendered };
        this.save(now);
        return rendered;
    }

    /** 指标：学习/转化/使用率分开算，不把用过当好用。 */
    metrics(now = this.now()) {
        this.ensureDaily(now);
        const items = this.state.items;
        const byStage = {};
        for (const k of Object.keys(STAGE_LABELS)) byStage[k] = 0;
        for (const it of items) {
            const st = it.muted ? 'muted' : (it.stage && STAGE_LABELS[it.stage] ? it.stage : 'common');
            byStage[st] = (byStage[st] || 0) + 1;
        }
        const activePhrase = items.filter(it => !it.muted && (it.stage === 'sprout' || it.stage === 'common'));
        const usedEver = activePhrase.filter(it => (Number(it.useCount) || 0) > 0).length;
        const used7d = activePhrase.filter(it => Array.isArray(it.uses) && it.uses.some(u => now - (Date.parse(u.at) || 0) <= 7 * 86400000)).length;
        const firstUseHours = items.filter(it => it.firstUsedAt && it.createdAt).map(it => (Date.parse(it.firstUsedAt) - Date.parse(it.createdAt)) / 3600000);
        const usedSamples = items.filter(it => it.firstUsedAt).map(it => ({ id: it.id, hours: Math.round(((Date.parse(it.firstUsedAt) - Date.parse(it.createdAt)) / 3600000) * 10) / 10 }));
        const byOrigin = { taught: 0, heard: 0, coined: 0, other: 0 };
        for (const it of items) {
            const o = it.origin || inferOrigin(it.source);
            const key = o === 'coiled' ? 'coined' : (o === 'self' ? 'coined' : (byOrigin[o] !== undefined ? o : 'other'));
            byOrigin[key] += 1;
        }
        const sproutItems = items.filter(it => it.stage === 'sprout');
        const heardUsed = this.state.heard.filter(h => h.status === 'promoted').length;
        return {
            date: this.state.daily.date, turnSeq: this.state.turnSeq || 0,
            total: items.length, active: activePhrase.length, muted: items.filter(it => it.muted).length,
            byStage, byOrigin, heard: { total: this.state.heard.length, promoted: heardUsed },
            feedbackCount: this.state.feedbackLog.length,
            usage: {
                usesTotal: items.reduce((a, it) => a + (Number(it.useCount) || 0), 0),
                usedEver, usageCoverageAll: activePhrase.length ? Math.round(usedEver / activePhrase.length * 100) / 100 : 0,
                used7d, usageCoverage7d: activePhrase.length ? Math.round(used7d / activePhrase.length * 100) / 100 : 0,
                restNow: items.filter(it => it.restUntil && Date.parse(it.restUntil) > now).length,
            },
            sprout: {
                current: sproutItems.length,
                usedTotal: items.filter(it => it.firstUsedAt).length,
                usedWithin24h: items.filter(it => it.firstUsedAt && (Date.parse(it.firstUsedAt) - Date.parse(it.createdAt)) <= 24 * 3600000).length,
                usedWithin48h: items.filter(it => it.firstUsedAt && (Date.parse(it.firstUsedAt) - Date.parse(it.createdAt)) <= 48 * 3600000).length,
                medianFirstUseHours: firstUseHours.length ? Math.round([...firstUseHours].sort((a, b) => a - b)[Math.floor(firstUseHours.length / 2)] * 10) / 10 : null,
                samples: usedSamples,
            },
            daily: { newCount: this.state.daily.newCount, disposeCount: this.state.daily.disposeCount, rec: { ...this.state.daily.rec } },
        };
    }

    stats() {
        const now = this.now();
        const out = {};
        for (const k of Object.keys(LANGUAGE_KIND_LABELS)) out[k] = 0;
        let muted = 0, active = 0;
        for (const it of this.state.items) {
            if (out[it.kind] !== undefined) out[it.kind] += 1;
            if (it.muted) muted += 1;
            else if (this.effectiveStrength(it, now) >= LANGUAGE_MIN_PROMPT_STRENGTH && it.stage !== 'dormant' && it.stage !== 'sediment') active += 1;
        }
        const m = this.metrics(now);
        return {
            total: this.state.items.length, active, muted, byKind: out, feedbackCount: this.state.feedbackLog.length,
            heardCount: this.state.heard.length, byStage: m.byStage, byOrigin: m.byOrigin,
            usage: m.usage, sprout: m.sprout, daily: { date: m.date, ...m.daily }, turnSeq: m.turnSeq,
        };
    }
}
