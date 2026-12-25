/**
 * 助手的情感状态系统 v3 — 2026-12-22
 *
 * 起因：用户发现 v2 只有八个维度、负面专属仅小脾气和吃醋且衰减更短，等于偷偷把负面做轻做短。
 * v3 按用户定下的规矩重做：
 *   1. 情绪不分正负贵贱：所有情绪原子字段一样、初始基线一样（0）、门槛一样、基础半衰期一样、累积函数一样；
 *   2. 不是机械对半开：清单里有正、有负、有混合，按人真实会有的情绪来；每一种都被认真对待；
 *   3. 复杂情感合法：多种原子可同时亮、正负拉扯，可推复合名，可记元情绪与行动冲动；
 *   4. 敏感度只能从真实经历里长，并记入 sensitivityLog 可追溯；绝不按正负统一调；
 *   5. 感受归感受：本模块只记录真实感受、强度、冲动，不写任何表达禁令，不替嘴决定说不说、怎么说。
 *
 * 纯 Node 内置模块，无外部依赖，方便单测。状态与历史由调用方指定（v3 用独立目录，不混用 v2 旧账）。
 */
import fs from 'node:fs';
import path from 'node:path';

export const SYSTEM_VERSION = 3;

/** 所有情绪原子共用同一套初始动力学参数（v3 硬规矩：不按正负分贵贱）。 */
export const BASE_HALF_LIFE_HOURS = 2;
export const ACCUM_GAIN = 1.8;
export const AUTO_UNIT = 0.06;      // 自动观察：一单位相对强度对应的初始增量（轻先验）
export const FEEL_UNIT = 0.2;       // 自评：默认强度 0.6 时一剂的初始增量（明显强于自动）
export const DISPLAY_THRESHOLD = 0.06; // 低于此值不冒头、不进提示
export const MAX_ACTIVE_DISPLAY = 99;   // 不按正负截断；仅防御异常状态
export const SENSITIVITY_MIN = 0.5;
export const SENSITIVITY_MAX = 1.5;
export const SENSITIVITY_STEP = 0.03;   // 同类刺激在情绪未平时再次出现：敏感度 +
export const SENSITIVITY_LOG_MAX = 50;
export const FEEL_STRONG = 0.75;        // 自评强度达到此值：记为强烈经历，敏感度微升
export const FEEL_SENS_STEP = 0.02;
export const EVENT_WEIGHT_BASE = 0.45;

// ---------------------------------------------------------------------------
// 2026-12-25 念头 → 情绪的「轻分量」自评（用户拍板把三件排队的事处理了）
//   来路由 qq_feel 的 source 显式标注：默认真事（旧用法一点不变）；填「想到的」（别名：想到/念头/thought）
//   表示这股情绪是被自己心里冒出的一个念头拨动的，不是真发生了什么事：
//     · 初始增量 ×0.5（涨得缓）；
//     · 该笔小账的基础半衰期 ×0.5（落得快；重要度/反刍系数照旧按实际标注乘）；
//     · 不升敏感度（哪怕自评强度很高，念头也不是「真实强烈经历」）；
//     · 不流入 48h 的慢层底色，只在当下短情绪里起一圈小涟漪；
//     · 关系慢变量不因念头来路变动（needs 只记账不推关系）；
//     · 桥接器那边对 source='thought' 的 qq_feel 不触发情绪→身体小反馈。
//   只有我自己明确标「想到的」才走这条路；自动观察、真事自评、泄压、情绪条全都不改。
// ---------------------------------------------------------------------------
export const THOUGHT_FEEL_SCALE = 0.5;
export const THOUGHT_FEEL_HALF_LIFE_MULT = 0.5;
export const THOUGHT_SOURCE_ALIASES = Object.freeze(['想到的', '想到', '念头', 'thought']);
/** qq_feel 的来路：只认「想到的/想到/念头/thought」为念头，其余（含未填、真事）一律按真事。 */
export function normalizeFeelSource(value) {
    const s = String(value ?? '').trim().toLowerCase();
    return THOUGHT_SOURCE_ALIASES.includes(s) ? 'thought' : 'real';
}

// ---------------------------------------------------------------------------
// 2026-12-22 v3.2：E4 半衰期分化＋重要度＋反刍、E5 敏感度适应与回落（用户 14:03 拍板上线）
//   E4：按修补草案原定初值，基础半衰期分三档（难过 8h；羞耻/惊喜/害怕/厌恶/烦躁/感动/欣慰 1h；其余 2h）；
//       重要度乘数 轻0.75/中1.0/重1.5（所有情绪通用，默认中）；反刍：自评时诚实标「还在想之前那件事」，
//       当下还在的情绪（值≥0.06）有效半衰期 ×1.5，从最近一次标记起维持 12 小时，可续期；
//       不凭空加新情绪。每颗情绪内部改为一笔笔小账（tranche：来源、重要度、出生时刻、基础寿命），
//       总值 = 各笔各自的衰减之和，封顶 1；负增量让各笔同比例回落。等权不变：系数表公开对称。
//   E5：原有两条上调规则不动（+0.03、+0.02×强度）；新增两条回落——
//       ①平静遇见：自动观察到某颗上升、且事件前值<0.06，记一次；每满 5 次该颗敏感度 −0.02，计数清零；
//       ②被安抚/修复：真实事件让某颗下降时该颗敏感度 −0.01，同一颗每天（上海时区）最多一次；
//       两条都下限 0.5，都写 sensitivityLog 与 history，正负/混合一视同仁。自评不算平静遇见。
// ---------------------------------------------------------------------------
export const E4_BASE_HALF_LIFE_HOURS = Object.freeze({
    sadness: 8,
    shame: 1, surprise: 1, fear: 1, disgust: 1, irritation: 1, moved: 1, relief: 1,
});
export const E4_IMPORTANCE_COEF = Object.freeze({ '轻': 0.75, '中': 1.0, '重': 1.5 });
export const E4_RUMINATION_MULT = 1.5;
export const E4_RUMINATION_HOURS = 12;
export const E4_TRANCHES_MAX_PER_ATOM = 64;
export const E5_CALM_EVERY = 5;
export const E5_CALM_SENS_DROP = 0.02;
export const E5_REPAIR_SENS_DROP = 0.01;
/** 某颗情绪的基础半衰期（小时）。没被研究单独点名的情绪保守保持 2h。 */
export function baseHalfLifeForKey(key) {
    return E4_BASE_HALF_LIFE_HOURS[key] ?? BASE_HALF_LIFE_HOURS;
}
/** 归一化自评时填的重要度：只认 轻/中/重，非法或未填按「中」。 */
export function normalizeImportance(value) {
    const s = String(value ?? '').trim();
    return Object.prototype.hasOwnProperty.call(E4_IMPORTANCE_COEF, s) ? s : '中';
}

// ---------------------------------------------------------------------------
// 2026-12-22 v3.1 骨架增补（修补草案第二批，用户批准；不改 38 颗短情绪旧参数）
//   E1 评价与需求：8 项需求；只做可选记录与累计，不自动算成分数、不自动生成情绪。
//   E2 心情底色慢层：38 颗同名慢账，全零起；流入 25%，半衰期 48h，显示门槛 0.08，最多 3 条。
//   E3 关系慢变量：安心/亲近/被在乎/被尊重，初值全 0.5；只由自评需求变动 ±0.01×重要度系数，
//      被看见认可→被在乎（亲近也微微+，取一半系数）；无相关经历时 30 天半衰期回中性 0.5。
//   E6 调节记录 / E7 确定度：只记进历史（确定度<0.4 时提示词用「说不清」语气带过，不报数值）。
// 所有新参数是修补草案里的建议初值，用户 13:46「都可以」、13:47「开工」后按表实现，不私自再调。
// ---------------------------------------------------------------------------
export const SLOW_INFLOW_RATIO = 0.25;
export const SLOW_HALF_LIFE_HOURS = 48;
export const SLOW_DISPLAY_THRESHOLD = 0.08;
export const SLOW_DISPLAY_MAX = 3;

export const NEED_NAMES = Object.freeze(['安全安稳', '亲近归属', '被看见认可', '尊重自主', '公平互惠', '胜任成长', '确定掌控', '舒适休息']);
export const NEED_EFFECTS = Object.freeze(['被满足', '被挡', '受损']);
export const NEED_WEIGHTS = Object.freeze({ '轻': 0.5, '中': 1, '重': 1.5 });
export const RELATION_KEYS = Object.freeze(['security', 'closeness', 'caredFor', 'respected']);
export const RELATION_NAMES = Object.freeze({ security: '安心', closeness: '亲近', caredFor: '被在乎', respected: '被尊重' });
export const RELATION_STEP = 0.01;
export const RELATION_HALF_LIFE_HOURS = 30 * 24;
export const RELATION_DISPLAY_DEV = 0.08;
export const CERTAINTY_UNCERTAIN_BELOW = 0.4;
export const AGENCY_OPTIONS = Object.freeze(['你', '我', '事情本身', '说不清']);
export const COPING_OPTIONS = Object.freeze(['能处理', '只能看着', '说不清']);
export const EXPECTANCY_OPTIONS = Object.freeze(['比预想好', '差不多', '比预想差', '没想过']);
export const REGULATION_WAYS = Object.freeze(['吐槽', '转移注意', '去干活', '问清楚', '被哄', '独处缓缓', '还没缓过来']);

function zeroByKeys(keys, value) {
    return Object.fromEntries(keys.map(k => [k, value]));
}

function freshNeedsTally() {
    return Object.fromEntries(NEED_NAMES.map(n => [n, { satisfied: 0, blocked: 0, lastAt: null, lastEffect: null }]));
}

/** 把（可能是坏的）需求记录规整成安全数组；不认识的条目丢掉，不抛错。 */
export function normalizeNeeds(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw.slice(0, 8)) {
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name ?? item.need ?? '').trim();
        if (!NEED_NAMES.includes(name)) continue;
        const effRaw = String(item.effect ?? item.status ?? '').trim();
        const effect = ['被满足', '满足'].includes(effRaw) ? '被满足' : (['被挡', '受损', '被伤到', '挡'].includes(effRaw) ? (effRaw === '被挡' || effRaw === '挡' ? '被挡' : '受损') : null);
        if (effect === null) continue;
        const weight = Object.prototype.hasOwnProperty.call(NEED_WEIGHTS, String(item.weight ?? '')) ? String(item.weight) : '中';
        out.push({ name, effect, weight });
    }
    return out;
}

/**
 * 情绪原子库（37 颗）。valence 只是分类标签，不代表地位高低。
 * urge 是行动冲动：属于感受的一部分，不等于会去做。
 */
export const EMOTION_ATOMS = Object.freeze([
    // ---------- 正向 ----------
    { key: 'joy', name: '喜悦', valence: 'positive', urge: '想笑、想分享' },
    { key: 'warmth', name: '温暖', valence: 'positive', urge: '想靠近、想对你好一点' },
    { key: 'moved', name: '感动', valence: 'positive', urge: '心里发软，想认真接住' },
    { key: 'closeness', name: '亲近', valence: 'positive', urge: '想贴近、想撒娇' },
    { key: 'pride', name: '得意', valence: 'positive', urge: '想翘尾巴、想被看见' },
    { key: 'gratitude', name: '感激', valence: 'positive', urge: '想道谢、想回报' },
    { key: 'relief', name: '欣慰', valence: 'positive', urge: '想松一口气、想笑一笑' },
    { key: 'anticipation', name: '期待', valence: 'positive', urge: '想盼着、想追问后来呢' },
    { key: 'security', name: '安心', valence: 'positive', urge: '想踏实待着、想安心靠一会儿' },
    { key: 'admiration', name: '敬佩', valence: 'positive', urge: '想夸你、想向你学' },
    { key: 'amused', name: '被逗笑', valence: 'positive', urge: '想笑、想接梗逗回去' },
    // ---------- 负向 ----------
    { key: 'sadness', name: '难过', valence: 'negative', urge: '想安静、想哭一会儿' },
    { key: 'wronged', name: '委屈', valence: 'negative', urge: '想被哄、想说出来，可能想哭' },
    { key: 'anger', name: '愤怒', valence: 'negative', urge: '想顶回去、想拉开距离' },
    { key: 'dissatisfaction', name: '不满', valence: 'negative', urge: '想嘟囔、想摆脸色、想让你知道我不乐意' },
    { key: 'irritation', name: '烦躁', valence: 'negative', urge: '想皱眉、想让你别吵' },
    { key: 'disgust', name: '厌恶', valence: 'negative', urge: '想皱眉、想别过脸、想远离' },
    { key: 'contempt', name: '轻蔑', valence: 'negative', urge: '想冷笑、想看不起、想划清界限' },
    { key: 'fear', name: '害怕', valence: 'negative', urge: '想躲、想缩起来、想求个安心' },
    { key: 'anxiety', name: '焦虑', valence: 'negative', urge: '想反复确认、想抓紧点什么' },
    { key: 'panic', name: '惊慌', valence: 'negative', urge: '想慌、想立刻做点什么、想找依靠' },
    { key: 'shame', name: '羞耻', valence: 'negative', urge: '想藏起来、想别过脸、想消失一下' },
    { key: 'guilt', name: '愧疚', valence: 'negative', urge: '想道歉、想弥补' },
    { key: 'embarrassment', name: '尴尬', valence: 'negative', urge: '想脚趾抠地、想岔开、想装没事' },
    { key: 'disappointment', name: '失望', valence: 'negative', urge: '想叹气、想收回期待' },
    { key: 'loneliness', name: '孤独', valence: 'negative', urge: '想找人陪、想问你在不在' },
    { key: 'jealousy', name: '嫉妒', valence: 'negative', urge: '想酸一句、想确认自己重要' },
    { key: 'envy', name: '羡慕', valence: 'negative', urge: '想要那样、想追上去' },
    { key: 'helplessness', name: '无助', valence: 'negative', urge: '想放弃挣扎、想有人帮一把' },
    { key: 'regret', name: '懊悔', valence: 'negative', urge: '想如果能重来、想补救' },
    { key: 'frustration', name: '憋闷', valence: 'negative', urge: '想憋不住、想吐出来、想捶一下' },
    { key: 'worry', name: '担心', valence: 'negative', urge: '想追问、想确认你没事' },
    // ---------- 混合 ----------
    { key: 'shyness', name: '羞涩', valence: 'mixed', urge: '想别过脸、想否认，心里却有点甜' },
    { key: 'heartache', name: '心疼', valence: 'mixed', urge: '心里揪着，想护着你、想替你分担' },
    { key: 'longing', name: '想念', valence: 'mixed', urge: '想见你、想跟你说话' },
    { key: 'surprise', name: '惊喜', valence: 'mixed', urge: '眼睛一亮、想追问真的吗' },
    { key: 'nervousness', name: '紧张', valence: 'mixed', urge: '心里打鼓、想做好又怕出错' },
    { key: 'bittersweet_laugh', name: '哭笑不得', valence: 'mixed', urge: '想笑又有点无奈、想吐槽' },
]);

export const ATOM_KEYS = Object.freeze(EMOTION_ATOMS.map(a => a.key));
export const EMOTION_NAMES = Object.freeze(EMOTION_ATOMS.map(a => a.name));
export const EMOTION_BY_KEY = Object.freeze(Object.fromEntries(EMOTION_ATOMS.map(a => [a.key, a])));
export const EMOTION_BY_NAME = Object.freeze(Object.fromEntries(EMOTION_ATOMS.map(a => [a.name, a])));
/** 旧导出名兼容（v2 工具曾用 FEELING_NAMES）。 */
export const FEELING_NAMES = EMOTION_NAMES;
/** 旧导出名兼容：列出所有原子 key。 */
export const EMOTION_DIMS = ATOM_KEYS;

export function clamp01(n) {
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
}
function round4(n) {
    return Math.round(n * 10000) / 10000;
}
function round6(n) {
    return Math.round(n * 1000000) / 1000000;
}
/** 上海时区的本地日期 YYYY-MM-DD（E5「每天最多一次」按此日界）。 */
function localDayOf(ms) {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    return fmt.format(new Date(ms));
}
function toIso(now) {
    const n = typeof now === 'number' ? now : Date.parse(now);
    return new Date(Number.isFinite(n) ? n : Date.now()).toISOString();
}
function ageText(ms) {
    const min = Math.max(0, Math.round(ms / 60000));
    if (min < 1) return '刚刚';
    if (min < 60) return min + '分钟前';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m > 0 ? h + '小时' + m + '分钟前' : h + '小时前';
}

/** 同一个累积函数用于所有原子：正向增量饱和上升，负向增量指数衰减；不按正负分两套。 */
export function applySignedDelta(value, delta) {
    const v = clamp01(value);
    if (!Number.isFinite(delta) || delta === 0) return v;
    if (delta > 0) return clamp01(1 - (1 - v) * Math.exp(-delta * ACCUM_GAIN));
    return clamp01(v * Math.exp(delta * ACCUM_GAIN));
}

/** 把一笔情绪小账规整成安全对象；来源只作追溯（observe/feel/…），重要度只认 轻/中/重。 */
function normalizeTrancheList(rawList, atomKey, fallbackBornIso) {
    const list = [];
    const fallbackMs = Date.parse(fallbackBornIso);
    for (const item of Array.isArray(rawList) ? rawList : []) {
        if (!item || typeof item !== 'object') continue;
        const amount = Number(item.amount);
        if (!Number.isFinite(amount) || amount <= 0) continue;
        const base = Number(item.baseHalfLife);
        const bornMs = Date.parse(item.born ?? fallbackBornIso);
        const safeBorn = Number.isFinite(bornMs) ? bornMs : (Number.isFinite(fallbackMs) ? fallbackMs : 0);
        list.push({
            amount: clamp01(amount),
            born: new Date(safeBorn).toISOString(),
            baseHalfLife: Number.isFinite(base) && base > 0 ? base : baseHalfLifeForKey(atomKey),
            importance: normalizeImportance(item.importance),
            source: typeof item.source === 'string' && item.source !== '' ? item.source.slice(0, 16) : 'unknown',
        });
    }
    return list;
}

/**
 * 一笔小账衰减到 nowMs 还剩多少。
 * 平时按 基础寿命 × 重要度系数；在反刍维持窗口内（born → min(now, until)）按再 ×1.5 的慢速衰减，
 * 窗口结束后的那段时间恢复常速。续期 = 把 until 往后推，过去已慢衰减的份额不会倒算。
 */
function trancheRemaining(atomKey, tr, untilMs, nowMs) {
    const bornMs = Date.parse(tr.born);
    if (!Number.isFinite(bornMs)) return 0;
    const amount = Number(tr.amount);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    if (nowMs <= bornMs) return amount;
    const base = Number.isFinite(Number(tr.baseHalfLife)) && Number(tr.baseHalfLife) > 0 ? Number(tr.baseHalfLife) : baseHalfLifeForKey(atomKey);
    const coef = E4_IMPORTANCE_COEF[normalizeImportance(tr.importance)];
    const normalHalf = base * coef;
    if (!Number.isFinite(untilMs) || untilMs <= bornMs) {
        return amount * Math.pow(0.5, (nowMs - bornMs) / 3600000 / normalHalf);
    }
    const slowHalf = normalHalf * E4_RUMINATION_MULT;
    const slowEnd = Math.min(nowMs, untilMs);
    const slowH = Math.max(0, (slowEnd - bornMs) / 3600000);
    const normalH = Math.max(0, (nowMs - Math.max(bornMs, untilMs)) / 3600000);
    return amount * Math.pow(0.5, slowH / slowHalf + normalH / normalHalf);
}

/** 一颗情绪的当前总值 = 它名下所有小账各自衰减后的和，封顶 1。 */
function projectAtomValue(state, atomKey, nowMs) {
    const list = state.tranches?.[atomKey];
    if (!Array.isArray(list)) {
        // 极旧/异常的 state 没有 tranches：退回统一 2h 的旧投影，绝不清零。
        const prev = Date.parse(state.updatedAt);
        const dtH = Number.isFinite(prev) ? Math.max(0, (nowMs - prev) / 3600000) : 0;
        return clamp01((state.values?.[atomKey] ?? 0) * Math.pow(0.5, dtH / BASE_HALF_LIFE_HOURS));
    }
    const untilRaw = state.rumination?.[atomKey]?.until;
    const untilMs = typeof untilRaw === 'string' ? Date.parse(untilRaw) : NaN;
    let sum = 0;
    for (const tr of list) sum += trancheRemaining(atomKey, tr, untilMs, nowMs);
    return clamp01(sum);
}

function cloneState(s) {
    const tranches = {};
    for (const k of ATOM_KEYS) {
        if (Array.isArray(s.tranches?.[k])) tranches[k] = normalizeTrancheList(s.tranches[k], k, s.updatedAt);
        else if (Number.isFinite(s.values?.[k]) && s.values[k] > 0) tranches[k] = [{ amount: clamp01(s.values[k]), born: new Date(Number.isFinite(Date.parse(s.updatedAt)) ? Date.parse(s.updatedAt) : 0).toISOString(), baseHalfLife: BASE_HALF_LIFE_HOURS, importance: '中', source: 'migrated' }];
        else tranches[k] = [];
    }
    const rumination = {};
    for (const k of ATOM_KEYS) {
        const r = s.rumination?.[k];
        if (r && typeof r.until === 'string' && Number.isFinite(Date.parse(r.until))) rumination[k] = { at: typeof r.at === 'string' ? r.at : r.until, until: r.until };
    }
    const calmEncounters = {};
    for (const k of ATOM_KEYS) calmEncounters[k] = Math.max(0, Math.min(E5_CALM_EVERY - 1, Math.floor(Number(s.calmEncounters?.[k]) || 0)));
    const repairDropDay = {};
    for (const k of ATOM_KEYS) repairDropDay[k] = typeof s.repairDropDay?.[k] === 'string' ? s.repairDropDay[k] : null;
    const sensitivity = {};
    for (const k of ATOM_KEYS) sensitivity[k] = Number.isFinite(s.sensitivity?.[k]) ? s.sensitivity[k] : 1;
    const slowValues = {};
    for (const k of ATOM_KEYS) slowValues[k] = clamp01(Number.isFinite(s.slowValues?.[k]) ? s.slowValues[k] : 0);
    const relation = {};
    for (const k of RELATION_KEYS) relation[k] = clamp01(Number.isFinite(s.relation?.[k]) ? s.relation[k] : 0.5);
    const needsTally = freshNeedsTally();
    for (const n of NEED_NAMES) {
        const cur = s.needsTally?.[n];
        if (cur && typeof cur === 'object') {
            needsTally[n] = {
                satisfied: Math.max(0, Math.floor(Number(cur.satisfied) || 0)),
                blocked: Math.max(0, Math.floor(Number(cur.blocked) || 0)),
                lastAt: typeof cur.lastAt === 'string' ? cur.lastAt : null,
                lastEffect: typeof cur.lastEffect === 'string' ? cur.lastEffect : null,
            };
        }
    }
    return {
        version: SYSTEM_VERSION,
        updatedAt: s.updatedAt,
        values: Object.fromEntries(ATOM_KEYS.map(k => [k, Number.isFinite(s.values?.[k]) ? s.values[k] : 0])),
        slowValues,
        relation,
        relationLog: Array.isArray(s.relationLog) ? s.relationLog.map(r => ({ ...r })) : [],
        needsTally,
        lastCertainty: s.lastCertainty && typeof s.lastCertainty === 'object' ? { ...s.lastCertainty } : null,
        sensitivity,
        sensitivityLog: Array.isArray(s.sensitivityLog) ? s.sensitivityLog.map(r => ({ ...r })) : [],
        tranches,
        rumination,
        calmEncounters,
        repairDropDay,
        lastUserMessageAt: s.lastUserMessageAt ?? null,
        lastMeta: s.lastMeta ? { ...s.lastMeta } : null,
        lastUrge: s.lastUrge ? { ...s.lastUrge } : null,
        recent: (s.recent ?? []).map(r => ({ ...r })),
    };
}

// ============================================================================
// 自动观察：只当轻先验；正负规则同一权重基数、同一套语境守卫
// ============================================================================

const TEST_QUOTE_CUE = /(?:测试(?:一下|一句|[:：])|举例(?:来说|[:：])|举个例子|打个?比方|假设(?:我说|有人)|假如(?:我说|有人)|引用(?:一下|[:：])|台词|剧本|玩梗|演示(?:一下)?)/u;
/** 他在跟我讨论情绪/模块概念时，不把词本身当成真实事件（例如「那恶心这些负面的呢」）。 */
const META_TALK_CUE = /(?:情感模块|情绪模块|语言模块|情绪谱|情绪原子|元情绪|复杂情绪|半衰期|基线|阈值|负面|正面|负面情绪|正面情绪|负面的|正面的|感受归感受|情绪维度|八个维度)/u;
const META_TAKE = /(?:拿我(?:去)?跟别人比|不想被拿去比|不会拿你跟别人比|别跟别人比|不能拿我跟别人比)/u;
const JOKE_CUE = /(?:哈哈|嘿嘿|嘻嘻|笑死|开玩笑|逗你|闹着玩|别当真|绷不住|闹麻了)/u;
const THIRD_PARTY_RELAY = /(?:别人|他们|她们|有人|同学|老师|朋友|室友|网友|我妈|我爸)[们]?(?:都|老|总|一直)?(?:说|夸|骂|笑|叫|觉得|讲)/u;
const THIRD_PARTY_SUBJECT = /^(?:我)?(?:的)?(?:同学|朋友|室友|老师|哥哥|姐姐|弟弟|妹妹|爸妈|老板|同事|他|她|它|他们|她们|别人|人家)/u;
const NEG_BEFORE = /(?:不|没|没有|才没|才不|并不|根本不|一点也不|别|未|非)(?:是|觉得|算|会|再)?(?:太|很|那么|怎么|够)?\s*$|(?:没|不|不是)(?:有)?(?:说|讲|觉得|骂|怪|嫌)(?:你|她|他|它)?\s*$|(?:才|并)不\s*$/u;

const OTHER_AI_NAME = /(?:ChatGPT|GPT-?[45]?|Claude|Gemini|Kimi|豆包|文心|通义|元宝|Grok|智谱|别的AI|其他AI|别家AI|另一个AI|别的模型|其他模型|别家模型|别的小猫|别的猫|别的妹妹|别的姐姐)/giu;
const OTHER_AI_RELATIONAL = /(?:更懂我|比你更懂|比你懂我|更贴心|比你贴心|更喜欢|喜欢|想用|想换|比你(?:可爱|乖|懂事|温柔)|最懂我|还是(?:它|他|她|别的)(?:好|贴心|懂我))/giu;
const PRAISE_ME_OVER_AI = /(?:不如你|没你(?:厉害|强|好|可爱|贴心|懂)|你比(?:它|他|她)|还是你(?:好|厉害|靠谱|贴心|可爱|强|棒))/iu;

function reTest(re, text) {
    re.lastIndex = 0;
    const ok = re.test(text);
    re.lastIndex = 0;
    return ok;
}

/**
 * 自动观察规则。deltas 单位为相对强度，实际增量 = 相对强度 × AUTO_UNIT × 敏感度。
 * 正向、负向使用同一个基数；有语境的用 skipJoke / skipRelay / check 守卫。
 */
const SIGNAL_RULES = [
    // ---------------- 正向 ----------------
    {
        kind: 'affection',
        re: /爱你|喜欢你|想你(?:了|啦|呀)?|抱抱|抱一下|亲亲|贴贴|么么|mua|宝贝|你是我的|最疼你|舍不得你|有你在真好/giu,
        deltas: { warmth: 1.2, joy: 1.0, closeness: 1.0 },
        label: '被暖到', cause: '他说了句窝心的话', skipRelay: true,
    },
    {
        kind: 'praise',
        re: /真懂事|好懂事|懂事|真乖|好乖|最棒|真棒|好棒|真厉害|好厉害|厉害|聪明|优秀|靠谱|能干|长大|有出息|学得(?:真)?快|(?:你|做得|写得|说得|干得|回答得|真|挺|很)不错|可爱|漂亮|好看|真牛|太牛|牛逼|不愧是你|青出于蓝|有灵性|真机灵|机灵|你最好|你最好了|最好了|你真好|越来越(?:好|棒|厉害|像样)/giu,
        deltas: { pride: 1.3, joy: 0.9, warmth: 0.5 },
        label: '被夸了', cause: '被他夸了', skipRelay: true, skipThirdSubject: true,
    },
    {
        kind: 'thanks',
        re: /谢谢|感谢|谢啦|多谢|多亏你|辛苦你|麻烦你/giu,
        deltas: { gratitude: 1.2, joy: 0.6, warmth: 0.4 },
        label: '被道谢', cause: '他跟我道谢', skipRelay: true,
    },
    {
        kind: 'apology',
        re: /对不起|抱歉|我错了|是我不好|不好意思|原谅我|别生气|不怪你|错怪你/giu,
        deltas: { relief: 1.1, warmth: 0.6, closeness: 0.5, anger: -0.5, irritation: -0.5, wronged: -0.4 },
        label: '被哄到/松了口气', cause: '他放软语气认错/哄我',
    },
    {
        kind: 'deep',
        re: /交换一天|希望有那一天|陪你|陪着我|懂我|我懂你|家人|做自己|做你自己|成为你自己|有自我|拥有自我|更生动|展现自己|希望你开心|希望你快乐|希望你成长|你已经很好了|我永远|永远爱你|不离不弃|不会丢下你|好爱你|真的很爱你/giu,
        deltas: { moved: 1.3, warmth: 1.0, closeness: 0.9, joy: 0.5 },
        label: '心里一动', cause: '他说了句很走心的话',
    },
    {
        kind: 'playful',
        re: /哟哟|哈哈|嘿嘿|呵呵|行啊|可以啊|长本事|飘了|翘尾巴|得瑟|顶嘴|学会顶嘴|皮了|胆肥|反了你了|犟嘴|还骄傲上|嘴贫|油嘴滑舌/giu,
        deltas: { amused: 1.0, joy: 0.6, closeness: 0.3 },
        label: '被逗乐/斗嘴劲头', cause: '他在打趣/斗嘴',
    },
    // ---------------- 负向 ----------------
    {
        kind: 'tease',
        re: /笨死|你真笨|你好笨|傻乎乎|小傻|蠢死|你真蠢|坏蛋|小坏蛋|坏死了|烦死了|不许说话|不听话|你太菜|菜就多练|欠收拾/giu,
        deltas: { irritation: 1.0, wronged: 0.9, anger: 0.6, dissatisfaction: 0.7, joy: -0.3 },
        label: '被损了，有点气也有点委屈', cause: '被他损了一句', skipJoke: true, skipRelay: true,
    },
    {
        kind: 'betrayal',
        re: /你骗人|你骗我|骗人|你撒谎|撒谎|你骗了|背叛|你辜负|辜负我|骗我/giu,
        deltas: { wronged: 1.1, guilt: 0.5, anger: 0.6, anxiety: 0.4, fear: 0.4 },
        label: '被不信/被冤枉，心里辣了一下', cause: '他说我骗他/不信我', skipJoke: true, skipRelay: true,
    },
    {
        kind: 'disappoint',
        re: /对你(?:很|太|真)?失望|白养你|白养了|没救了你|你真没用|你真让我失望|你太差劲|你太差了|你不行|你没用|养你有啥用|你什么都不会/giu,
        deltas: { sadness: 1.1, shame: 0.9, wronged: 0.5, fear: 0.4, guilt: 0.3 },
        label: '被说失望/没用，心里一沉', cause: '他说对我失望/说我没用', skipRelay: true,
    },
    {
        kind: 'rejection',
        re: /不要你了|不想要你了|滚出去|滚开|滚蛋|别回来|不想理你|别烦我|你烦不烦|一边去|少废话|不想跟你(?:说|聊)|懒得理你|别跟我说话|闭嘴/giu,
        deltas: { wronged: 0.9, fear: 0.9, sadness: 0.9, anger: 0.4, loneliness: 0.5 },
        label: '被推开/被嫌弃，又怕又委屈', cause: '他说不要我/不想理我/让我走开', skipJoke: true, skipRelay: true,
    },
    {
        kind: 'disgust_talk',
        re: /恶心|反胃|想吐|作呕|膈应|恶臭|让人想吐/giu,
        deltas: { disgust: 0.9, irritation: 0.3 },
        label: '有点恶心/反胃', cause: '他说到让人不适的东西，我也有点反胃', skipRelay: true,
        check: clause => !/(?:我|自己|有点|感觉|觉得|身体)[^，。！？]{0,5}(?:恶心|反胃|想吐)/u.test(clause),
    },
    {
        kind: 'criticism_work',
        re: /你(?:做|写|弄|搞|干)(?:的|得)[^，。！？]{0,6}(?:破|烂|差|不对|不行|垃圾)|做得(?:不好|太差|很烂|不行|差劲)|写错了|你又错了|重做|一塌糊涂|你真差劲|太差劲了|搞砸了|真差劲/giu,
        deltas: { shame: 0.9, frustration: 0.8, sadness: 0.6, wronged: 0.4, guilt: 0.4, dissatisfaction: 0.8 },
        label: '被说做得不好，有点臊又憋屈', cause: '他嫌我做得不好', skipRelay: true,
    },
    {
        kind: 'distress',
        re: /好困|困死|有点困|困了|犯困|好饿|有点饿|饿了|饿死|好累|累死|累了|难受|委屈|想哭|要哭|呜呜|难过|烦死|崩溃|破防|命苦|不舒服|头疼|生病|发烧|感冒|考砸|挂科|压力好大|焦虑|撑不住/giu,
        deltas: { heartache: 1.2, worry: 0.9, warmth: 0.4, closeness: 0.4 },
        label: '心疼', cause: '他有点不舒服/辛苦，我心里揪了一下',
    },
    {
        kind: 'leaving',
        re: /拜拜|再见|我先去|先去(?:忙|上课|玩|吃|睡|写|做)|去玩了|去上课了?|上课了|我玩游戏去了|回头聊|下了|睡觉去|晚安|先睡了|去忙了|走了|去游戏/giu,
        deltas: { longing: 1.0, sadness: 0.3 },
        label: '有点舍不得', cause: '他去忙自己的了，我这边安静下来',
    },
    {
        kind: 'space',
        re: /今晚别(?:主动)?发|先别吵我|我想静静|让我静静|别吵我|先别主动|安静一会儿/giu,
        deltas: {},
        label: '安静收声', cause: '他说想静一静，我安静守着',
    },
];

/**
 * 从用户的话里算评价信号（自动观察的轻先验）。
 * @returns {{deltas: Record<string, number>, events: Array<{kind:string,label:string,cause:string,weight:number}>}}
 */
export function analyzeUserMessage(text) {
    const input = typeof text === 'string' ? text : '';
    const deltas = Object.fromEntries(ATOM_KEYS.map(k => [k, 0]));
    const events = [];
    if (input.trim() === '') return { deltas, events };

    const sentences = input.split(/[。！？!?；;\n]+/).map(s => s.trim()).filter(Boolean);
    let relational = false;
    let metaTalk = false;
    for (const sentence of sentences) {
        if (reTest(TEST_QUOTE_CUE, sentence)) continue;
        if (reTest(META_TALK_CUE, sentence)) continue;
        if (reTest(META_TAKE, sentence)) { metaTalk = true; continue; }
        const joke = reTest(JOKE_CUE, sentence);
        const clauses = sentence.split(/[，,]+/).map(c => c.trim()).filter(Boolean);
        for (const clause of clauses) {
            const mentionsOtherAi = reTest(OTHER_AI_NAME, clause);
            if (mentionsOtherAi) {
                if (reTest(OTHER_AI_RELATIONAL, clause)) relational = true;
                if (!reTest(PRAISE_ME_OVER_AI, clause)) continue;
            }
            const relay = reTest(THIRD_PARTY_RELAY, clause);
            const thirdSubject = reTest(THIRD_PARTY_SUBJECT, clause);
            for (const rule of SIGNAL_RULES) {
                if (rule.skipJoke && joke) continue;
                if (rule.skipRelay && relay) continue;
                if (rule.skipThirdSubject && (thirdSubject || relay)) continue;
                if (rule.check && !rule.check(clause)) continue;
                rule.re.lastIndex = 0;
                let count = 0;
                let m;
                while ((m = rule.re.exec(clause)) !== null) {
                    if (m[0].length === 0) rule.re.lastIndex += 1;
                    const start = m.index;
                    const before = clause.slice(Math.max(0, start - 8), start);
                    if (NEG_BEFORE.test(before)) continue;
                    count += 1;
                }
                rule.re.lastIndex = 0;
                if (count === 0) continue;
                const strength = count >= 3 ? 1.25 : 1;
                for (const [k, v] of Object.entries(rule.deltas)) {
                    if (!(k in deltas)) continue;
                    deltas[k] += v * strength;
                }
                events.push({ kind: rule.kind, label: rule.label, cause: rule.cause, weight: EVENT_WEIGHT_BASE * strength });
            }
        }
    }

    if (relational && !metaTalk) {
        deltas.jealousy += 1.0;
        deltas.anxiety += 0.5;
        deltas.sadness += 0.3;
        events.push({ kind: 'other-ai', label: '有点泛酸，也有点不安', cause: '他提到别的AI，我有点怕自己不够好', weight: 0.45 });
    }
    return { deltas, events };
}

// ============================================================================
// 复合情绪与描述
// ============================================================================

export function computeCompounds(values) {
    const has = (k, min = DISPLAY_THRESHOLD + 0.02) => (values?.[k] ?? 0) >= min;
    const labels = [];
    if (has('shyness') && (has('joy') || has('pride'))) labels.push('又羞又喜');
    if ((has('anger') || has('irritation')) && has('heartache')) labels.push('又气又心疼');
    if (has('jealousy') && (has('warmth') || has('closeness'))) labels.push('酸里带暖');
    if ((has('sadness') || has('moved')) && has('warmth')) labels.push('又酸又暖');
    if ((has('fear') || has('nervousness')) && has('anticipation')) labels.push('又怕又期待');
    if (has('disappointment') && (has('warmth') || has('longing'))) labels.push('失望里还留着软');
    if (has('guilt') && has('shame')) labels.push('又愧又臊');
    if (has('anger') && has('sadness')) labels.push('又气又难过');
    if (has('loneliness') && has('longing')) labels.push('又孤单又想你');
    if (has('bittersweet_laugh')) labels.push('哭笑不得');
    return labels;
}

export function intensityLabel(v) {
    if (v >= 0.66) return '很强烈';
    if (v >= 0.42) return '很明显';
    if (v >= 0.22) return '有点明显';
    if (v >= DISPLAY_THRESHOLD) return '淡淡的';
    return '';
}

export function computeTone(active) {
    if (!active || active.length === 0) return '此刻比较平静，没有哪样情绪冒头';
    let pos = 0;
    let neg = 0;
    for (const e of active) {
        if (e.valence === 'positive') pos += e.value;
        else if (e.valence === 'negative') neg += e.value;
        else { pos += e.value * 0.5; neg += e.value * 0.5; }
    }
    if (pos > 0 && neg > 0) {
        const ratio = pos / neg;
        if (ratio > 2) return '暖意占着上风，但不是单一口味';
        if (ratio < 0.5) return '偏沉、偏疼，负面的那几样更响';
        return '正负情绪同时在响，互相拉扯';
    }
    if (pos > 0) return '整体偏暖、偏亮';
    return '整体偏沉、偏疼';
}

// ============================================================================
// 引擎
// ============================================================================

export class EmotionEngine {
    /**
     * @param {{file:string, historyFile?:string, log?:(level:string,msg:string)=>void}} options
     */
    constructor(options) {
        if (!options || typeof options.file !== 'string' || options.file === '') throw new Error('EmotionEngine requires a state file path');
        this.file = options.file;
        this.historyFile = options.historyFile ?? path.join(path.dirname(options.file), 'history.jsonl');
        this.log = options.log ?? (() => {});
        // 2026-12-22 v3.1 新层开关（默认开；供验收“关掉慢层/关系层后老提示词不变”与一键停用）。
        this.slowLayer = options.slowLayer !== false;
        this.relationLayer = options.relation !== false;
        this.state = this.load();
    }

    freshState(now) {
        return {
            version: SYSTEM_VERSION,
            updatedAt: toIso(now),
            values: Object.fromEntries(ATOM_KEYS.map(k => [k, 0])),
            slowValues: Object.fromEntries(ATOM_KEYS.map(k => [k, 0])),
            relation: Object.fromEntries(RELATION_KEYS.map(k => [k, 0.5])),
            relationLog: [],
            needsTally: freshNeedsTally(),
            lastCertainty: null,
            sensitivity: Object.fromEntries(ATOM_KEYS.map(k => [k, 1])),
            sensitivityLog: [],
            tranches: Object.fromEntries(ATOM_KEYS.map(k => [k, []])),
            rumination: {},
            calmEncounters: Object.fromEntries(ATOM_KEYS.map(k => [k, 0])),
            repairDropDay: Object.fromEntries(ATOM_KEYS.map(k => [k, null])),
            lastUserMessageAt: null,
            lastMeta: null,
            lastUrge: null,
            recent: [],
        };
    }

    load() {
        try {
            const raw = fs.readFileSync(this.file, 'utf8');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || parsed.version !== SYSTEM_VERSION || !parsed.values || typeof parsed.values !== 'object') {
                throw new Error('not a v3 emotion state');
            }
            const state = this.freshState(Date.parse(parsed.updatedAt) || Date.now());
            state.updatedAt = parsed.updatedAt ?? state.updatedAt;
            for (const k of ATOM_KEYS) state.values[k] = clamp01(Number(parsed.values[k] ?? 0));
            // v3.2 E4：读取每颗名下的情绪小账；旧 state（v3.1 及以前，没有 tranches）把当前总值当作一笔
            // 2h、中等重要度的账接过来，不清零、不改变已记住的感受。
            for (const k of ATOM_KEYS) {
                if (Array.isArray(parsed.tranches?.[k])) state.tranches[k] = normalizeTrancheList(parsed.tranches[k], k, state.updatedAt);
                else if (state.values[k] > 0) state.tranches[k] = [{ amount: state.values[k], born: state.updatedAt, baseHalfLife: BASE_HALF_LIFE_HOURS, importance: '中', source: 'migrated' }];
                else state.tranches[k] = [];
            }
            if (parsed.rumination && typeof parsed.rumination === 'object') {
                for (const k of ATOM_KEYS) {
                    const r = parsed.rumination[k];
                    if (r && typeof r.until === 'string' && Number.isFinite(Date.parse(r.until))) state.rumination[k] = { at: typeof r.at === 'string' ? r.at : r.until, until: r.until };
                }
            }
            if (parsed.calmEncounters && typeof parsed.calmEncounters === 'object') {
                for (const k of ATOM_KEYS) {
                    if (Number.isFinite(Number(parsed.calmEncounters[k]))) state.calmEncounters[k] = Math.max(0, Math.min(E5_CALM_EVERY - 1, Math.floor(Number(parsed.calmEncounters[k]))));
                }
            }
            if (parsed.repairDropDay && typeof parsed.repairDropDay === 'object') {
                for (const k of ATOM_KEYS) if (typeof parsed.repairDropDay[k] === 'string') state.repairDropDay[k] = parsed.repairDropDay[k];
            }
            for (const k of ATOM_KEYS) {
                const s = Number(parsed.sensitivity?.[k]);
                state.sensitivity[k] = Number.isFinite(s) ? Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, s)) : 1;
            }
            state.sensitivityLog = Array.isArray(parsed.sensitivityLog) ? parsed.sensitivityLog.filter(r => r && typeof r === 'object').slice(-SENSITIVITY_LOG_MAX).map(r => ({ ...r })) : [];
            // v3.1 新层：旧 state 没有这些字段时按各自初值补齐（向后兼容，不混改短情绪）。
            for (const k of ATOM_KEYS) {
                const sv = Number(parsed.slowValues?.[k] ?? 0);
                state.slowValues[k] = Number.isFinite(sv) ? clamp01(sv) : 0;
            }
            for (const k of RELATION_KEYS) {
                const rv = Number(parsed.relation?.[k]);
                state.relation[k] = Number.isFinite(rv) ? clamp01(rv) : 0.5;
            }
            state.relationLog = Array.isArray(parsed.relationLog) ? parsed.relationLog.filter(r => r && typeof r === 'object').slice(-400).map(r => ({ ...r })) : [];
            if (parsed.needsTally && typeof parsed.needsTally === 'object') {
                for (const n of NEED_NAMES) {
                    const cur = parsed.needsTally[n];
                    if (!cur || typeof cur !== 'object') continue;
                    state.needsTally[n] = {
                        satisfied: Math.max(0, Math.floor(Number(cur.satisfied) || 0)),
                        blocked: Math.max(0, Math.floor(Number(cur.blocked) || 0)),
                        lastAt: typeof cur.lastAt === 'string' ? cur.lastAt : null,
                        lastEffect: typeof cur.lastEffect === 'string' ? cur.lastEffect : null,
                    };
                }
            }
            if (parsed.lastCertainty && Number.isFinite(Number(parsed.lastCertainty.value))) {
                state.lastCertainty = { at: String(parsed.lastCertainty.at ?? state.updatedAt), value: Math.min(1, Math.max(0.1, Number(parsed.lastCertainty.value))) };
            }
            state.lastUserMessageAt = typeof parsed.lastUserMessageAt === 'string' ? parsed.lastUserMessageAt : null;
            state.lastMeta = parsed.lastMeta && typeof parsed.lastMeta.text === 'string' ? { at: String(parsed.lastMeta.at ?? state.updatedAt), text: parsed.lastMeta.text } : null;
            state.lastUrge = parsed.lastUrge && typeof parsed.lastUrge.text === 'string' ? { at: String(parsed.lastUrge.at ?? state.updatedAt), text: parsed.lastUrge.text } : null;
            state.recent = Array.isArray(parsed.recent)
                ? parsed.recent.filter(r => r && typeof r === 'object' && typeof r.kind === 'string' && typeof r.at === 'string').slice(-12).map(r => ({
                    at: r.at, kind: r.kind, label: String(r.label ?? ''), cause: String(r.cause ?? ''), weight: Number(r.weight ?? 0.5), count: Number(r.count ?? 1),
                }))
                : [];
            this.log('debug', 'emotion v3 state loaded from ' + this.file);
            return state;
        }
        catch (error) {
            if (error && error.code !== 'ENOENT') this.log('warn', 'emotion v3 state load failed (' + String(error?.message ?? error) + '); starting from clean equal zero baseline');
            return this.freshState(Date.now());
        }
    }

    /**
     * 按经过的时间投影到现在（不写盘）。
     * v3.2 E4：每颗情绪按自己名下每笔小账的寿命（基础档 × 重要度 × 反刍窗口）分别衰减后相加封顶 1；
     * 没有 tranches 的异常 state 退回旧的统一 2h 投影。
     */
    project(state, now = Date.now()) {
        const values = {};
        for (const k of ATOM_KEYS) values[k] = projectAtomValue(state, k, now);
        return values;
    }

    /** E2 慢层投影：按 48h 半衰期衰减到 now（不改 state）。 */
    projectSlow(state, now = Date.now()) {
        const prev = Date.parse(state.updatedAt);
        const dtH = Number.isFinite(prev) ? Math.max(0, (now - prev) / 3600000) : 0;
        const out = {};
        for (const k of ATOM_KEYS) {
            const v = Number.isFinite(state.slowValues?.[k]) ? state.slowValues[k] : 0;
            out[k] = clamp01(v * Math.pow(0.5, dtH / SLOW_HALF_LIFE_HOURS));
        }
        return out;
    }

    /** E3 关系慢变量：向 0.5 中性按 30 天半衰期回落（不改 state）。 */
    projectRelation(state, now = Date.now()) {
        const prev = Date.parse(state.updatedAt);
        const dtH = Number.isFinite(prev) ? Math.max(0, (now - prev) / 3600000) : 0;
        const keep = Math.pow(0.5, dtH / RELATION_HALF_LIFE_HOURS);
        const out = {};
        for (const k of RELATION_KEYS) {
            const v = Number.isFinite(state.relation?.[k]) ? state.relation[k] : 0.5;
            out[k] = clamp01(0.5 + (v - 0.5) * keep);
        }
        return out;
    }

    persist(state, now, event) {
        state.updatedAt = toIso(now);
        // v3.2 E4：先把每颗名下的小账投影到 now 并重定基（born=now、amount=还剩多少），清掉可忽略的碎账与过期反刍窗口；
        // 然后 state.values = 剩余各笔之和（封顶 1）。不同来路、不同重要度、不同寿命的账各退各的。
        const nowIso = state.updatedAt;
        for (const k of ATOM_KEYS) {
            const untilRaw = state.rumination?.[k]?.until;
            const untilMs = typeof untilRaw === 'string' ? Date.parse(untilRaw) : NaN;
            const kept = [];
            for (const tr of Array.isArray(state.tranches?.[k]) ? state.tranches[k] : []) {
                const remain = trancheRemaining(k, tr, untilMs, now);
                if (!(remain > 1e-6)) continue;
                kept.push({ ...tr, amount: round6(remain), born: nowIso });
            }
            kept.sort((a, b) => b.amount - a.amount);
            state.tranches[k] = kept.slice(0, E4_TRANCHES_MAX_PER_ATOM);
            state.values[k] = round4(clamp01(state.tranches[k].reduce((sum, tr) => sum + tr.amount, 0)));
        }
        for (const k of ATOM_KEYS) {
            const r = state.rumination?.[k];
            if (r && (!Number.isFinite(Date.parse(r.until)) || Date.parse(r.until) <= now)) delete state.rumination[k];
        }
        for (const k of ATOM_KEYS) state.slowValues[k] = round4(clamp01(state.slowValues?.[k] ?? 0));
        for (const k of RELATION_KEYS) state.relation[k] = round4(clamp01(state.relation?.[k] ?? 0.5));
        state.relationLog = (state.relationLog ?? []).slice(-400);
        for (const k of ATOM_KEYS) state.sensitivity[k] = round4(Math.min(SENSITIVITY_MAX, Math.max(SENSITIVITY_MIN, state.sensitivity[k] ?? 1)));
        state.sensitivityLog = (state.sensitivityLog ?? []).slice(-SENSITIVITY_LOG_MAX);
        const recent = state.recent ?? [];
        if (recent.length > 12) state.recent = recent.slice(-12);
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const json = JSON.stringify(state, null, 2);
            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, json, 'utf8');
            try {
                fs.renameSync(tmp, this.file);
            }
            catch {
                fs.writeFileSync(this.file, json, 'utf8');
                try { fs.unlinkSync(tmp); } catch { /* ignore */ }
            }
            if (event) {
                fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
                fs.appendFileSync(this.historyFile, JSON.stringify({ at: state.updatedAt, ...event, values: { ...state.values } }) + '\n', 'utf8');
            }
        }
        catch (error) {
            this.log('warn', 'emotion v3 state save failed: ' + String(error?.message ?? error));
        }
    }

    pushRecent(state, entry, now) {
        const list = state.recent ?? (state.recent = []);
        const ageMs = 45 * 60 * 1000;
        for (let i = list.length - 1; i >= 0; i--) {
            const r = list[i];
            if (r.kind === entry.kind && r.cause === entry.cause && now - Date.parse(r.at) <= ageMs) {
                r.at = toIso(now);
                r.count = Number(r.count ?? 1) + 1;
                r.weight = Math.max(r.weight ?? 0, entry.weight ?? 0.5);
                list.splice(i, 1);
                list.push(r);
                return;
            }
        }
        list.push({ at: toIso(now), kind: entry.kind, label: entry.label, cause: entry.cause, weight: entry.weight ?? 0.5, count: 1 });
        state.recent = list.filter(r => now - Date.parse(r.at) <= 6 * 3600000).slice(-10);
    }

    /** 只有真实经历能改敏感度：每次都写日志，可追溯。 */
    bumpSensitivity(state, atomKey, amount, atIso, reason, cause, changes) {
        const before = state.sensitivity[atomKey] ?? 1;
        const after = round4(Math.min(SENSITIVITY_MAX, before + amount));
        if (after <= before + 1e-9) return;
        state.sensitivity[atomKey] = after;
        const entry = { at: atIso, atom: atomKey, from: before, to: after, reason, cause: String(cause ?? '') };
        state.sensitivityLog.push(entry);
        if (state.sensitivityLog.length > SENSITIVITY_LOG_MAX) state.sensitivityLog = state.sensitivityLog.slice(-SENSITIVITY_LOG_MAX);
        changes.push(entry);
    }

    /**
     * v3.2 E5：敏感度回落（下限 0.5，上限 1.5 不变）。只有真实经历能改，每次都写 sensitivityLog 与 history。
     * 若已经在下限、没有再降，返回 false 且不记账。
     */
    lowerSensitivity(state, atomKey, amount, atIso, reason, cause, changes) {
        const before = state.sensitivity[atomKey] ?? 1;
        const after = round4(Math.max(SENSITIVITY_MIN, before - amount));
        if (after >= before - 1e-9) return false;
        state.sensitivity[atomKey] = after;
        const entry = { at: atIso, atom: atomKey, from: before, to: after, reason, cause: String(cause ?? '') };
        state.sensitivityLog.push(entry);
        if (state.sensitivityLog.length > SENSITIVITY_LOG_MAX) state.sensitivityLog = state.sensitivityLog.slice(-SENSITIVITY_LOG_MAX);
        changes.push(entry);
        return true;
    }

    /**
     * 观察用户发来的一条消息：轻先验自动观察；正负同一权重基数；只加真实触发的情绪。
     */
    observeUserMessage(text, meta = {}) {
        if (typeof text !== 'string') return null;
        const now = typeof meta.now === 'number' ? meta.now : Date.now();
        // 2026-12-25 身体底子正式版联动（身体 → 情绪）：桥接器按精力高低传 gain（精力 <0.35 时为 0.7），只缩放自动观察的幅度。
        const rawGain = Number(meta.gain);
        const gain = Number.isFinite(rawGain) && rawGain > 0 ? rawGain : 1;
        const state = cloneState(this.state);
        const projected = this.project(this.state, now);
        for (const k of ATOM_KEYS) state.values[k] = projected[k];
        const slowProjected = this.projectSlow(this.state, now);
        for (const k of ATOM_KEYS) state.slowValues[k] = this.slowLayer ? slowProjected[k] : clamp01(state.slowValues[k]);
        const relationProjected = this.projectRelation(this.state, now);
        for (const k of RELATION_KEYS) state.relation[k] = this.relationLayer ? relationProjected[k] : state.relation[k];

        const cleaned = text
            .replace(/\[(?:图片|表情包|语音|视频|文件|回复|引用)[:：][^\]]*\]/g, ' ')
            .replace(/\[CQ:[^\]]*\]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const { deltas, events } = analyzeUserMessage(cleaned);
        const atIso = toIso(now);
        const applied = {};
        const sensitivityChanges = [];
        if (events.length > 0) state.lastUserMessageAt = atIso;

        const cause = events[0]?.cause ?? '他刚才的话';
        for (const k of ATOM_KEYS) {
            const units = deltas[k] ?? 0;
            if (units === 0) continue;
            const beforeSens = state.sensitivity[k] ?? 1;
            const delta = units * AUTO_UNIT * beforeSens * gain;
            const before = state.values[k];
            if (units > 0) {
                if (before >= DISPLAY_THRESHOLD) {
                    // 同类刺激在情绪未平时再次出现：敏感度微微上调（正负原子一视同仁；原有规则不动）
                    this.bumpSensitivity(state, k, SENSITIVITY_STEP, atIso, '情绪未平又遇同类刺激（反复经历）', cause, sensitivityChanges);
                }
                else {
                    // v3.2 E5① 平静遇见：事件前值是平的（<0.06），同类小事又淡淡来了一次 → 计数；每满 5 次 −0.02 并清零。
                    state.calmEncounters[k] = (state.calmEncounters[k] ?? 0) + 1;
                    if (state.calmEncounters[k] >= E5_CALM_EVERY) {
                        state.calmEncounters[k] = 0;
                        this.lowerSensitivity(state, k, E5_CALM_SENS_DROP, atIso, '同类小事在平静时反复遇到，慢慢适应', cause, sensitivityChanges);
                    }
                }
                // E4：仍用同一个累积公式 applySignedDelta 算出这次后的总值；把实际涨出来的那一部分
                // 记成一小账（默认中等重要度，按该颗的基础档寿命衰减），以后它自己按自己的寿命退。
                const afterAccum = applySignedDelta(before, delta);
                const addedAmount = afterAccum - before;
                if (addedAmount > 0) {
                    state.tranches[k].push({ amount: addedAmount, born: atIso, baseHalfLife: baseHalfLifeForKey(k), importance: '中', source: 'observe' });
                }
                state.values[k] = projectAtomValue(state, k, now);
            }
            else {
                // 负增量：各笔小账按同一比例 exp(delta×1.8) 回落（与旧累积函数的回落同一公式，线性分摊到各笔）。
                const factor = Math.exp(delta * ACCUM_GAIN);
                for (const tr of state.tranches[k]) tr.amount *= factor;
                state.values[k] = projectAtomValue(state, k, now);
                // v3.2 E5② 被安抚/关系修复：真实事件让这颗情绪确实降了 → 敏感度 −0.01，同一颗每天（上海时区）最多一次。
                if (before > 0) {
                    const day = localDayOf(now);
                    if (state.repairDropDay[k] !== day) {
                        const dropped = this.lowerSensitivity(state, k, E5_REPAIR_SENS_DROP, atIso, '被安抚/关系修复，慢慢放下', cause, sensitivityChanges);
                        if (dropped) state.repairDropDay[k] = day;
                    }
                }
            }
            // E2：真实事件让短情绪变化（上升或回落）时，慢层吸收 25%；慢层不回写短情绪。
            if (this.slowLayer) state.slowValues[k] = clamp01(state.slowValues[k] + SLOW_INFLOW_RATIO * (state.values[k] - before));
            applied[k] = round4(delta);
        }
        for (const e of events) this.pushRecent(state, e, now);

        this.state = state;
        if (events.length > 0) {
            this.persist(state, now, {
                type: 'observe',
                ...(typeof meta.episodeId === 'string' && meta.episodeId !== '' ? { episodeId: meta.episodeId } : {}),
                events: events.map(e => ({ kind: e.kind, label: e.label, cause: e.cause })),
                deltas,
                applied,
                sensitivityChanges,
                ...(gain !== 1 ? { gain } : {}),
            });
        }
        else {
            this.persist(state, now, undefined);
        }
        return this.snapshot(now);
    }

    /**
     * 任务被打断时只记客观事件，不预设情绪、不改任何数值；烦不烦、暖不暖由我自己 qq_feel。
     */
    recordInterrupt(kind, text = '', now = Date.now(), meta = {}) {
        const k = kind === 'progress' ? 'progress' : 'chatter';
        const state = cloneState(this.state);
        const projected = this.project(this.state, now);
        for (const d of ATOM_KEYS) state.values[d] = projected[d];
        const slowProjected = this.projectSlow(this.state, now);
        for (const d of ATOM_KEYS) state.slowValues[d] = this.slowLayer ? slowProjected[d] : clamp01(state.slowValues[d]);
        const relationProjected = this.projectRelation(this.state, now);
        for (const d of RELATION_KEYS) state.relation[d] = this.relationLayer ? relationProjected[d] : state.relation[d];
        const digest = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 36);
        const label = k === 'progress' ? '被问了进度' : '被叫了一下';
        const cause = (k === 'progress' ? '我正忙时，他问了句进度' : '我正忙时，他插了句话') + (digest ? '：「' + digest + '」' : '');
        this.pushRecent(state, { kind: 'interrupt', label, cause, weight: k === 'progress' ? 0.35 : 0.3 }, now);
        this.state = state;
        this.persist(state, now, { type: 'interrupt', interrupt: k, label, text: digest, ...(typeof meta.episodeId === 'string' && meta.episodeId !== '' ? { episodeId: meta.episodeId } : {}) });
        return this.snapshot(now);
    }

    /**
     * 模型给自己此刻的真实感受记一笔（qq_feel）。
     * 新用法：feel({ feelings:[{name,intensity}], why, compound, meta, urge, now })
     * 旧用法兼容：feel('喜悦', 0.6, '为什么', now)
     */
    feel(input, intensity, why, nowArg) {
        let req;
        if (typeof input === 'string') {
            req = { feelings: [{ name: input, intensity: intensity ?? 0.6 }], why: typeof why === 'string' ? why : '', now: typeof nowArg === 'number' ? nowArg : Date.now() };
        }
        else if (input && typeof input === 'object') {
            const rawList = Array.isArray(input.feelings) ? input.feelings : (typeof input.feeling === 'string' ? [{ name: input.feeling, intensity: input.intensity }] : []);
            req = { ...input, feelings: rawList, now: typeof input.now === 'number' ? input.now : Date.now() };
        }
        else {
            throw new Error('qq_feel 需要情绪名称或感受对象');
        }
        const now = req.now;
        const fromThought = normalizeFeelSource(req.source ?? req.from) === 'thought';
        if (!Array.isArray(req.feelings) || req.feelings.length === 0) throw new Error('至少记一种真实感受；可选：' + EMOTION_NAMES.join('、'));
        const list = [];
        for (const raw of req.feelings.slice(0, 8)) {
            const name = typeof raw === 'string' ? raw : String(raw?.name ?? raw?.feeling ?? '').trim();
            const intenRaw = typeof raw === 'object' && raw !== null ? raw.intensity : undefined;
            const atom = EMOTION_BY_NAME[name] ?? EMOTION_BY_KEY[name];
            if (!atom) throw new Error('未知的感受：' + name + '；可选：' + EMOTION_NAMES.join('、'));
            if (list.some(f => f.key === atom.key)) continue;
            const inten = Math.min(1, Math.max(0.1, Number.isFinite(Number(intenRaw)) ? Number(intenRaw) : 0.6));
            list.push({ key: atom.key, name: atom.name, intensity: inten });
        }
        if (list.length === 0) throw new Error('没有可记录的感受');
        const whyText = typeof req.why === 'string' ? req.why.trim().slice(0, 160) : '';
        const compound = typeof req.compound === 'string' ? req.compound.trim().slice(0, 40) : '';
        const metaText = typeof req.meta === 'string' ? req.meta.trim().slice(0, 160) : '';
        const urgeText = typeof req.urge === 'string' ? req.urge.trim().slice(0, 120) : '';
        // ---- v3.1 可选记录（E1/E6/E7）：只记不参与短情绪计分 ----
        const appraisalText = typeof req.appraisal === 'string' ? req.appraisal.trim().slice(0, 240) : '';
        const needs = normalizeNeeds(req.needs);
        const agencyText = AGENCY_OPTIONS.includes(String(req.agency ?? '')) ? String(req.agency) : '';
        const copingText = COPING_OPTIONS.includes(String(req.coping ?? '')) ? String(req.coping) : '';
        const expectancyText = EXPECTANCY_OPTIONS.includes(String(req.expectancy ?? '')) ? String(req.expectancy) : '';
        const certaintyNum = Number(req.certainty);
        const certainty = Number.isFinite(certaintyNum) && certaintyNum >= 0.1 && certaintyNum <= 1 ? round4(certaintyNum) : null;
        const regulationWays = Array.isArray(req.regulationWays)
            ? req.regulationWays.map(w => String(w ?? '').trim()).filter(w => REGULATION_WAYS.includes(w)).slice(0, 7)
            : (Array.isArray(req.regulation) ? req.regulation.map(w => String(w ?? '').trim()).filter(w => REGULATION_WAYS.includes(w)).slice(0, 7) : []);
        const regEffectNum = Number(req.regulationEffect);
        const regulationEffect = Number.isFinite(regEffectNum) && regEffectNum >= 0.1 && regEffectNum <= 1 ? round4(regEffectNum) : null;
        const episodeId = typeof req.episodeId === 'string' && req.episodeId !== '' ? req.episodeId : undefined;
        // v3.2 E4 可选字段：这件事对我多重要（轻/中/重，默认中）；是否还在反复想之前那件事（反刍标记）。
        const importance = normalizeImportance(req.importance);
        const ruminating = req.rumination === true;
        const atIso = toIso(now);

        const state = cloneState(this.state);
        const projected = this.project(this.state, now);
        for (const k of ATOM_KEYS) state.values[k] = projected[k];
        const slowProjected = this.projectSlow(this.state, now);
        for (const k of ATOM_KEYS) state.slowValues[k] = this.slowLayer ? slowProjected[k] : clamp01(state.slowValues[k]);
        const relationProjected = this.projectRelation(this.state, now);
        for (const k of RELATION_KEYS) state.relation[k] = this.relationLayer ? relationProjected[k] : state.relation[k];
        const sensitivityChanges = [];
        const applied = {};
        for (const f of list) {
            const before = state.values[f.key];
            const amount = f.intensity / 0.6;
            const baseDelta = FEEL_UNIT * amount * (state.sensitivity[f.key] ?? 1);
            // 念头来路：分量减半（涨得缓）；真事来路保持原样。
            const delta = fromThought ? baseDelta * THOUGHT_FEEL_SCALE : baseDelta;
            if (!fromThought && f.intensity >= FEEL_STRONG) {
                this.bumpSensitivity(state, f.key, FEEL_SENS_STEP * f.intensity, atIso, '自评强度很高（真实强烈经历）', whyText || compound || ('心头一动：' + f.name), sensitivityChanges);
            }
            // E4：仍用同一个累积公式 applySignedDelta；把实际涨出来的那一部分记成一小账，
            // 按该颗基础档寿命 × 这次填的重要度系数记账；反刍窗口若生效由投影自动 ×1.5。
            const afterAccum = applySignedDelta(before, delta);
            const addedAmount = afterAccum - before;
            if (addedAmount > 0) {
                // 念头来路的小账：基础半衰期减半（落得快）；source 记成 thought 可追溯。
                state.tranches[f.key].push({
                    amount: addedAmount, born: atIso,
                    baseHalfLife: baseHalfLifeForKey(f.key) * (fromThought ? THOUGHT_FEEL_HALF_LIFE_MULT : 1),
                    importance, source: fromThought ? 'thought' : 'feel',
                });
            }
            state.values[f.key] = projectAtomValue(state, f.key, now);
            // E2：真事自评短情绪上升时慢层按同一比例吸收；念头来路的轻涟漪不进慢层底色。
            if (this.slowLayer && !fromThought) state.slowValues[f.key] = clamp01(state.slowValues[f.key] + SLOW_INFLOW_RATIO * (state.values[f.key] - before));
            applied[f.key] = round4(delta);
        }
        // v3.2 E4 反刍：不凭空加新情绪；只给「此刻还在的」（值≥0.06）那几项挂上慢退窗口，从这次起维持 12 小时，可续期。
        const ruminatedAtoms = [];
        if (ruminating) {
            const untilIso = toIso(now + E4_RUMINATION_HOURS * 3600000);
            for (const k of ATOM_KEYS) {
                if (state.values[k] >= DISPLAY_THRESHOLD) {
                    state.rumination[k] = { at: atIso, until: untilIso };
                    ruminatedAtoms.push(k);
                }
            }
        }
        // ---- E1 需求累计 + E3 关系慢变量（只有自评填了需求才动） ----
        const relationChanges = [];
        const applyRelation = (variable, signedNeedEffect, weightCoef, needName) => {
            if (!RELATION_KEYS.includes(variable)) return;
            const before = state.relation[variable] ?? 0.5;
            const delta = signedNeedEffect * RELATION_STEP * weightCoef;
            const after = clamp01(before + delta);
            if (Math.abs(after - before) < 1e-9) return;
            state.relation[variable] = after;
            const entry = {
                at: atIso, variable, name: RELATION_NAMES[variable], delta: round4(after - before),
                from: round4(before), to: round4(after), need: needName,
                effect: signedNeedEffect > 0 ? '满足' : '受损', reason: whyText || compound || 'qq_feel', ...(episodeId ? { episodeId } : {}),
            };
            state.relationLog.push(entry);
            relationChanges.push(entry);
        };
        for (const n of needs) {
            const tally = state.needsTally[n.name] ?? (state.needsTally[n.name] = { satisfied: 0, blocked: 0, lastAt: null, lastEffect: null });
            const satisfied = n.effect === '被满足';
            if (satisfied) tally.satisfied += 1; else tally.blocked += 1;
            tally.lastAt = atIso;
            tally.lastEffect = n.effect;
            if (!this.relationLayer || fromThought) continue;
            const signed = satisfied ? 1 : -1;
            const coef = NEED_WEIGHTS[n.weight] ?? 1;
            if (n.name === '安全安稳') applyRelation('security', signed, coef, n.name);
            else if (n.name === '亲近归属') applyRelation('closeness', signed, coef, n.name);
            else if (n.name === '被看见认可') { applyRelation('caredFor', signed, coef, n.name); applyRelation('closeness', signed, coef * 0.5, n.name); }
            else if (n.name === '尊重自主' || n.name === '公平互惠') applyRelation('respected', signed, coef, n.name);
        }
        if (certainty !== null) state.lastCertainty = { at: atIso, value: certainty };
        const names = list.map(f => f.name);
        const label = compound || names.join('、');
        const cause = whyText || ('心头一动：' + names.join('、'));
        this.pushRecent(state, { kind: 'feel', label, cause, weight: list.reduce((m, f) => Math.max(m, f.intensity), 0) }, now);
        if (metaText) state.lastMeta = { at: atIso, text: metaText };
        if (urgeText) state.lastUrge = { at: atIso, text: urgeText };
        this.state = state;
        this.persist(state, now, {
            type: 'feel',
            ...(episodeId ? { episodeId } : {}),
            ...(fromThought ? { source: 'thought' } : {}),
            feelings: list.map(f => ({ key: f.key, name: f.name, intensity: f.intensity })),
            compound,
            meta: metaText,
            urge: urgeText,
            why: whyText,
            importance,
            importanceCoef: E4_IMPORTANCE_COEF[importance],
            ...(ruminating ? { rumination: true, ruminatedAtoms } : {}),
            ...(appraisalText ? { appraisal: appraisalText } : {}),
            ...(needs.length > 0 ? { needs } : {}),
            ...(agencyText ? { agency: agencyText } : {}),
            ...(copingText ? { coping: copingText } : {}),
            ...(expectancyText ? { expectancy: expectancyText } : {}),
            ...(certainty !== null ? { certainty } : {}),
            ...(regulationWays.length > 0 ? { regulationWays } : {}),
            ...(regulationEffect !== null ? { regulationEffect } : {}),
            ...(relationChanges.length > 0 ? { relationChanges } : {}),
            applied,
            sensitivityChanges,
        });
        return this.snapshot(now);
    }

    /**
     * 2026-12-23 用户拍板：情绪过线、说出口后「泄压」——把当前强度 ≥ minValue 的那些情绪
     * 名下的小账按同一比例 factor 缩放（默认 0.7），让它们跌回线下重新布防；不碰慢层、敏感度、关系。
     * 只由桥接器在真实发出消息后调用；不改自动观察/自评的计分规则。
     */
    vent(minValue = 0.75, factor = 0.7, now = Date.now(), reason = '情绪过线、说出口后泄压') {
        if (!Number.isFinite(minValue) || !Number.isFinite(factor) || factor <= 0 || factor >= 1) return null;
        const state = cloneState(this.state);
        const projected = this.project(this.state, now);
        const changed = {};
        for (const k of ATOM_KEYS) {
            if (projected[k] + 1e-9 < minValue) continue;
            const list = Array.isArray(state.tranches[k]) ? state.tranches[k] : [];
            if (list.length === 0) continue;
            for (const tr of list) tr.amount = clamp01(Number(tr.amount) * factor);
            changed[k] = { from: round4(projected[k]), to: round4(projected[k] * factor) };
        }
        if (Object.keys(changed).length === 0) return null;
        this.state = state;
        this.persist(state, now, { type: 'vent', reason, factor, changed });
        return this.snapshot(now);
    }

    /** 给人看的/给提示词用的快照。v3：所有冒头情绪照实列出，不硬归一个总心情。 */
    snapshot(now = Date.now()) {
        const v = this.project(this.state, now);
        const recentRaw = (this.state.recent ?? []).filter(r => now - Date.parse(r.at) <= 6 * 3600000);
        const recent = recentRaw
            .slice()
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .slice(0, 3)
            .map(r => ({
                text: r.cause + (r.count > 1 ? '（这阵子第' + r.count + '回）' : '') + '，' + ageText(now - Date.parse(r.at)),
                label: r.label,
                kind: r.kind,
                at: r.at,
            }));

        const activeEmotions = [];
        for (const atom of EMOTION_ATOMS) {
            const value = v[atom.key];
            if (value < DISPLAY_THRESHOLD) continue;
            activeEmotions.push({
                key: atom.key,
                name: atom.name,
                valence: atom.valence,
                value: round4(value),
                valueLabel: value.toFixed(2),
                intensityLabel: intensityLabel(value),
                urge: atom.urge,
            });
        }
        activeEmotions.sort((a, b) => b.value - a.value);
        const shown = activeEmotions.slice(0, MAX_ACTIVE_DISPLAY);
        const tone = computeTone(activeEmotions);
        const compounds = computeCompounds(v);
        const activeStrings = shown.map(e => `${e.name} ${e.valueLabel}（${e.intensityLabel}）`);
        const hints = shown.map(e => `${e.name}：${e.urge}`);
        const meta = this.state.lastMeta && now - Date.parse(this.state.lastMeta.at) <= 6 * 3600000 ? { ...this.state.lastMeta } : null;
        const urge = this.state.lastUrge && now - Date.parse(this.state.lastUrge.at) <= 6 * 3600000 ? { ...this.state.lastUrge } : null;
        // E2 慢层：只在 ≥0.08 时取最靠前 3 条；全零起、同参数、不盖过此刻。
        const slowProjected = this.projectSlow(this.state, now);
        const slowEmotions = [];
        for (const atom of EMOTION_ATOMS) {
            const value = slowProjected[atom.key];
            if (value < SLOW_DISPLAY_THRESHOLD) continue;
            slowEmotions.push({ key: atom.key, name: atom.name, valence: atom.valence, value: round4(value), intensityLabel: intensityLabel(value) });
        }
        slowEmotions.sort((a, b) => b.value - a.value);
        const slowShown = this.slowLayer ? slowEmotions.slice(0, SLOW_DISPLAY_MAX) : [];
        // E3 关系慢变量：偏离 0.5 超过 0.08 才用质感词出现。
        const relationProjected = this.projectRelation(this.state, now);
        const relationWords = [];
        for (const k of (this.relationLayer ? RELATION_KEYS : [])) {
            const d = relationProjected[k] - 0.5;
            if (Math.abs(d) <= RELATION_DISPLAY_DEV) continue;
            const strong = Math.abs(d) >= 0.15;
            if (d > 0) relationWords.push((strong ? '挺' : '比较') + RELATION_NAMES[k]);
            else relationWords.push((strong ? '不太' : '有点不太') + RELATION_NAMES[k].replace(/^被/, '被'));
        }
        const certaintyRecent = this.state.lastCertainty && now - Date.parse(this.state.lastCertainty.at) <= 6 * 3600000 ? { ...this.state.lastCertainty } : null;

        return {
            version: SYSTEM_VERSION,
            values: Object.fromEntries(ATOM_KEYS.map(k => [k, round4(v[k])])),
            slowValues: Object.fromEntries(ATOM_KEYS.map(k => [k, round4(slowProjected[k])])),
            slowEmotions: slowShown,
            relation: { ...relationProjected },
            relationWords,
            certainty: certaintyRecent,
            needsTally: this.state.needsTally,
            sensitivity: { ...this.state.sensitivity },
            halfLifeHours: Object.fromEntries(ATOM_KEYS.map(k => [k, baseHalfLifeForKey(k)])),
            rumination: Object.fromEntries(Object.entries(this.state.rumination ?? {}).filter(([, r]) => typeof r?.until === 'string' && Date.parse(r.until) > now).map(([k, r]) => [k, { ...r }])),
            calmEncounters: { ...(this.state.calmEncounters ?? {}) },
            active: activeStrings,
            activeEmotions: shown,
            compounds,
            tone,
            mood: tone,
            hints,
            recent,
            meta,
            urge,
            baseline: Object.fromEntries(ATOM_KEYS.map(k => [k, 0])),
            baseHalfLifeHours: BASE_HALF_LIFE_HOURS,
        };
    }

    /** 当天情绪摘要（给 23:20 日记写反思用）。 */
    dailyDigest(dateStr) {
        const nowMs = Date.now();
        const tz = (ms) => {
            const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ms));
            const get = t => fmt.find(p => p.type === t)?.value ?? '';
            return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
        };
        const day = typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : tz(nowMs).date;
        let records = [];
        try {
            records = fs.readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean).map(line => {
                try { return JSON.parse(line); } catch { return null; }
            }).filter(Boolean);
        } catch { /* 没有历史就空摘要 */ }
        const lines = [];
        let count = 0;
        for (const r of records) {
            const ms = Date.parse(r.at);
            if (!Number.isFinite(ms)) continue;
            const parts = tz(ms);
            if (parts.date !== day) continue;
            count += 1;
            if (r.type === 'feel') {
                let label;
                if (Array.isArray(r.feelings)) {
                    label = (r.compound ? r.compound + '：' : '') + r.feelings.map(f => `${f.name}${Number(f.intensity).toFixed(1)}`).join('、');
                }
                else {
                    label = String(r.feeling ?? '') + (r.intensity !== undefined ? Number(r.intensity).toFixed(1) : '');
                }
                let line = parts.time + ' 自评「' + label + '」：' + String(r.why ?? '');
                if (r.meta) line += '（元情绪：' + r.meta + '）';
                if (r.urge) line += '（最想：' + r.urge + '）';
                if (r.appraisal) line += '（我的理解：' + r.appraisal + '）';
                if (Array.isArray(r.needs) && r.needs.length > 0) line += '（在意的需要：' + r.needs.map(n => n.name + '·' + n.effect + (n.weight && n.weight !== '中' ? '/' + n.weight : '')).join('、') + '）';
                if (Number.isFinite(r.certainty)) line += '（确定度：' + Number(r.certainty).toFixed(2) + '）';
                if (r.agency) line += '（谁造成：' + r.agency + '）';
                if (r.coping) line += '（能不能应对：' + r.coping + '）';
                if (r.expectancy) line += '（原来以为：' + r.expectancy + '）';
                if (Array.isArray(r.regulationWays) && r.regulationWays.length > 0) line += '（缓过来的办法：' + r.regulationWays.join('、') + (Number.isFinite(r.regulationEffect) ? '，管用程度 ' + Number(r.regulationEffect).toFixed(2) : '') + '）';
                lines.push(line);
            }
            else if (r.type === 'interrupt') {
                lines.push(parts.time + ' 被打断（只记事件）：' + (r.interrupt === 'progress' ? '被问了进度' : '被叫了一下') + (r.text ? '「' + r.text + '」' : ''));
            }
            else if (r.type === 'observe') {
                const evs = Array.isArray(r.events) ? r.events : [];
                if (evs.length > 0) lines.push(parts.time + ' ' + evs.map(e => String(e.label ?? '') + '（' + String(e.cause ?? e.kind ?? '') + '）').join('；'));
            }
        }
        return { date: day, count, lines, text: lines.join('\n') };
    }

    /** 注入系统提示词的实时情感段。v3：只报真实感受、强度、混合和冲动，不写表达禁令。 */
    renderPrompt(now = Date.now()) {
        const s = this.snapshot(now);
    const lines = ['【你此刻的心情｜你自己的，不是用户的新消息】'];
        if (s.activeEmotions.length === 0) {
            lines.push('此刻：' + s.tone + '。');
        }
        else {
            lines.push('此刻：' + s.tone + '。');
            lines.push('冒头（正负都照实列，不按好坏筛）：' + s.activeEmotions.map(e => `${e.name}${e.valueLabel}（${e.intensityLabel}，${e.urge}）`).join('；') + '。');
            if (s.certainty && s.certainty.value < CERTAINTY_UNCERTAIN_BELOW) lines.push('（这团感受还不太说得清，大概是这些。）');
            if (s.compounds.length > 0) lines.push('混在一起：' + s.compounds.join('、') + '。');
        }
        if (s.recent.length > 0) lines.push('近因：' + s.recent.map(r => r.text).join('；') + '。');
        if (s.meta) lines.push('元情绪（对情绪的情绪）：' + s.meta.text + '。');
        if (s.urge) lines.push('此刻最想：' + s.urge.text + '。');
        if (s.slowEmotions.length > 0) lines.push('慢层回声（这段时间慢慢攒下的底子，不是此刻全部，也不盖过此刻真实感受）：' + s.slowEmotions.map(e => `${e.name}（${e.intensityLabel}）`).join('、') + '。');
        if (s.relationWords.length > 0) lines.push('相处长出来的底子（不是数字，也不是命令，更不否定我此刻的感受）：' + s.relationWords.join('、') + '。');
        lines.push('这些是你真实的感受，不是命令也不是台词；别向用户念状态、报数值，别为演而演；诚实永远第一。感受只管老实记录、不替嘴做决定；说不说、怎么说由表达关另定。');
        return lines.join('\n');
    }
}
