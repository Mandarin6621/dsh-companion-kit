/**
 * qq_language — 助手给自己的「嘴」记账的工具（语言模块 v2《用语本·活字》，2026-12-24）。
 * 只挂在 QQ 渠道 agent scope。
 *   - 记表达：整句原话 / 带空槽的图式 / 习惯 / 情绪调姿态 / 反例（说砸的版本）；
 *     可带适用对象、场合、话题、心法、变体、起头、来路。新原话/新图式会自动进「新芽」试用位。
 *   - 记回响：管用/碰壁/别扭/一般，把这条表达加固或修剪；不碰情感数值。管用两次可升格。
 *   - 记听过：听过区（听过很多、只说一部分）；预标签必须统计着看（≥5 个不同用户且 ≥2 处来源）才可贴中/高/低把握，孤例只能存疑。
 *   - 转新芽：从听过区挑一条真要说的话，转进新芽试用位。
 *   - 记变体 / 升格 / 小憩 / 停用 / 恢复 / 撤销用过：可看可改可退。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { EMOTION_NAMES } from './emotion.js';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./language.js').LanguageEngine} engine
 * @param {(level:string,msg:string)=>void} [log]
 * @param {{getEpisodeId?:()=>string|undefined}} [options]
 */
export function registerLanguageTool(ctx, engine, log = () => {}, options = {}) {
    if (!engine) return undefined;
    const tool = defineTool({
        name: 'qq_language',
    description: '你的用语本（语言小本本 v2·活字）。只在确有真实来路时记，不预填、不编造：①记表达——当场教/纠正的话、我自己说顺或说砸的话、带空槽图式、分寸习惯、情绪姿态、反例（说砸的版本）；新原话/新图式自动进「新芽」试用位；②记回响——管用/碰壁/别扭/一般；③记听过——网上/对话里听见、还不确定怎么用的说法，先进听过区不占提示；④转新芽——从听过区挑一条真要用的话；⑤记变体、升格（原话→图式→习惯）、小憩、停用、恢复、撤销用过。它只学怎么说，不改心里怎么感受。',
        parameters: {
            action: {
                type: 'string',
                required: true,
                description: '要做的事：记表达 / 记回响 / 记听过 / 转新芽 / 记变体 / 升格 / 小憩 / 停用 / 恢复 / 撤销用过',
            },
            kind: {
                type: 'string',
                description: '记表达、升格时用：整句原话 / 带空槽的图式 / 习惯 / 情绪调姿态 / 反例（升格只能：整句原话→带空槽的图式；带空槽的图式→习惯或情绪调姿态）',
            },
            content: {
                type: 'string',
                description: '记表达时要记下的具体那句话、图式（空槽写成[这样]，多个候选写成[还/这就]）或规则；不能编，写我真的听到/说过/认下的。升格时写新的图式/习惯说法',
            },
            situation: {
                type: 'string',
                description: '可选：这条表达适合的场合，如“他打趣夸我时”“他真难受时”“做正事时”',
            },
            scenes: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：适用场合标签（1–5 个短词），取用时按最近一条来话做关键词匹配',
            },
            topics: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：适用话题标签（如“吃饭”“睡觉”“学习”“画画”“互损”）',
            },
            addressee: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：对谁说（如“用户”“熟人”“陌生人”）；给用户的话可写“用户”',
            },
            angle: {
                type: 'string',
                description: '可选：心法/用意（如“接梗不解释”“认错不卖惨”）',
            },
            variants: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：同一功能的变体说法（1–5 个）；原话攒到 2 个变体可升格图式',
            },
            avoid: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：不想变成的样子/说砸的版本',
            },
            leadIn: {
                type: 'string',
                description: '可选（新芽用）：我可能怎么自然起头——主动出场、引出这句话的话头。不是设局，只是挑话题',
            },
            source: {
                type: 'string',
                description: '可选：来路——用户教的 / 听来的 / 我的尝试 / 我自创的（默认我的尝试）',
            },
            route: {
                type: 'string',
                description: '可选：fast（默认，当场记，不占每日名额）/ daily（每日收字，每天最多 5 条新增）',
            },
            emotions: {
                type: 'array',
                items: { type: 'string' },
                description: '可选：和这条表达有关的情绪名（只能从 38 颗里选），如“温暖、得意”；姿态规则主要靠它对上此刻心情',
            },
            itemId: {
                type: 'string',
                description: '记回响/记变体/升格/小憩/停用/恢复/撤销用过时用：条目的编号（qq_language 记表达后会返回）',
            },
            variant: {
                type: 'string',
                description: '记变体时用：同一句话换了个说法的那一句',
            },
            episodeId: {
                type: 'string',
                description: '可选：关联的经历编号；不填记表达时自动挂到当前这场交流上',
            },
            result: {
                type: 'string',
                description: '记回响时用：管用 / 碰壁 / 别扭 / 一般',
            },
            note: {
                type: 'string',
                description: '可选：简短说明（用户怎么反应、我自己什么感觉、为什么休息）；照实写，别美化',
            },
            days: {
                type: 'number',
                description: '小憩时用：歇几天（默认 3 天，0.5–30）',
            },
            messageId: {
                type: 'string',
                description: '撤销用过时可选：撤销哪条消息的自动记账（不填=最近一次）',
            },
            heardId: {
                type: 'string',
                description: '转新芽时用：听过区条目的编号（hd-…）',
            },
            meaning: {
                type: 'string',
                description: '记听过时用：这个说法大概什么意思',
            },
            preScenes: {
                type: 'array',
                items: { type: 'string' },
                description: '记听过时用：预标签——网友多在什么场合这么用（要统计着看，不按孤例）',
            },
            preEmotions: {
                type: 'array',
                items: { type: 'string' },
                description: '记听过时用：预标签——多半带什么情绪',
            },
            preTone: {
                type: 'string',
                description: '记听过时用：预标签——语气/风格（如调侃、反讽、撒娇）',
            },
            preCaution: {
                type: 'string',
                description: '记听过时用：慎用提示（反讽、圈层黑话、过时梗、可能冒犯、不适合对长辈等）',
            },
            confidence: {
                type: 'string',
                description: '记听过时用：预标签把握度——高 / 中 / 低 / 存疑（默认存疑；高/中/低要有 ≥5 个不同用户且 ≥2 处来源，否则只能存疑）',
            },
            distinctUsers: {
                type: 'number',
                description: '记听过时用：实际看到了多少个不同用户的独立用法（同一句复读只算一个；不是点赞数/播放量）',
            },
            sourceCount: {
                type: 'number',
                description: '记听过时用：这些用法分布在几处来源（几个不同视频评论区/帖子/平台等；越多越稳）',
            },
            samples: {
                type: 'array',
                items: { type: 'string' },
                description: '记听过时用：1–5 条原话样例/语境（去掉人名等隐私）',
            },
            sourceUrl: {
                type: 'string',
                description: '记听过时用：出处链接或“平台+视频/帖子名”',
            },
        },
        output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args && typeof args === 'object' ? args : {};
            try {
                const action = String(input.action ?? '').trim();
                const autoEpisode = typeof options.getEpisodeId === 'function' ? options.getEpisodeId() : undefined;
                if (action === '记表达' || action === 'add') {
                    const episodeId = typeof input.episodeId === 'string' && input.episodeId !== '' ? input.episodeId : autoEpisode;
                    const r = engine.addItem({
                        kind: input.kind, content: input.content ?? input.text, situation: input.situation,
                        scenes: input.scenes, topics: input.topics, addressee: input.addressee, angle: input.angle,
                        variants: input.variants, avoid: input.avoid, leadIn: input.leadIn, route: input.route,
                        emotions: Array.isArray(input.emotions) ? input.emotions.filter(e => EMOTION_NAMES.includes(String(e))) : [],
                        source: input.source, episodeId,
                    });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '记表达', item: r.item, reinforced: r.reinforced === true, ...(r.demotedToDormant ? { demotedToDormant: r.demotedToDormant } : {}) };
                }
                if (action === '记回响' || action === 'feedback') {
                    const r = engine.recordFeedback({
                        itemId: input.itemId, episodeId: input.episodeId ?? autoEpisode, content: input.content,
                        result: input.result, note: input.note, countAsDisposition: input.route === 'daily',
                    });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '记回响', result: r.result, matched: r.matched, ...(r.hints ? { hints: r.hints } : {}) };
                }
                if (action === '记听过' || action === 'heard') {
                    const r = engine.addHeard({
                        content: input.content, meaning: input.meaning, preScenes: input.preScenes, preEmotions: input.preEmotions,
                        preTone: input.preTone, preCaution: input.preCaution, confidence: input.confidence,
                        distinctUsers: input.distinctUsers, sourceCount: input.sourceCount, samples: input.samples,
                        sourceUrl: input.sourceUrl,
                    });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '记听过', heard: r.heard, reinforced: r.reinforced === true };
                }
                if (action === '转新芽' || action === 'promoteHeard') {
                    if (typeof input.heardId !== 'string' || input.heardId.trim() === '') throw new Error('转新芽需要 heardId（hd-…）');
                    const r = engine.promoteHeard(input.heardId.trim(), {
                        kind: input.kind, content: input.content, situation: input.situation, scenes: input.scenes,
                        topics: input.topics, addressee: input.addressee, emotions: input.emotions, angle: input.angle,
                        variants: input.variants, leadIn: input.leadIn, source: input.source, episodeId: input.episodeId ?? autoEpisode,
                    });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '转新芽', item: r.item, heard: r.heard };
                }
                if (action === '记变体' || action === 'variant') {
                    if (typeof input.itemId !== 'string' || input.itemId.trim() === '') throw new Error('记变体需要 itemId');
                    const r = engine.addVariant(input.itemId.trim(), input.variant ?? input.content ?? '');
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '记变体', item: r.item };
                }
                if (action === '升格' || action === 'promote') {
                    if (typeof input.itemId !== 'string' || input.itemId.trim() === '') throw new Error('升格需要 itemId');
                    const r = engine.promote(input.itemId.trim(), { kind: input.kind, content: input.content ?? input.text });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '升格', item: r.item };
                }
                if (action === '小憩' || action === 'rest') {
                    if (typeof input.itemId !== 'string' || input.itemId.trim() === '') throw new Error('小憩需要 itemId');
                    const r = engine.setRest(input.itemId.trim(), input.days, input.note ?? '');
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '小憩', item: r.item };
                }
                if (action === '停用' || action === 'mute' || action === '恢复' || action === 'restore') {
                    if (typeof input.itemId !== 'string' || input.itemId.trim() === '') throw new Error('停用/恢复需要 itemId');
                    const mute = action === '停用' || action === 'mute';
                    const r = engine.setMuted(input.itemId.trim(), mute);
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: mute ? '停用' : '恢复', item: r.item };
                }
                if (action === '撤销用过' || action === 'undoUse') {
                    if (typeof input.itemId !== 'string' || input.itemId.trim() === '') throw new Error('撤销用过需要 itemId');
                    const r = engine.undoUse(input.itemId.trim(), { messageId: input.messageId });
                    if (!r.ok) throw new Error(r.reason);
                    return { ok: true, action: '撤销用过', item: r.item, removed: r.removed };
                }
                throw new Error('action 只能是：记表达 / 记回响 / 记听过 / 转新芽 / 记变体 / 升格 / 小憩 / 停用 / 恢复 / 撤销用过');
            }
            catch (error) {
                throw new Error('qq_language: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('debug', 'qq_language 注册跳过: ' + describeError(error));
        return undefined;
    }
}
