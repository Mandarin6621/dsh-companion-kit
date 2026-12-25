/**
 * qq_feel — 助手给自己的真实小情绪记一笔的 QQ 专属工具（2026-12-21 初版；2026-12-22 v3）。
 * 只注册在 QQ 渠道的 agent scope 里。状态由 EmotionEngine 保存并注入系统提示词。
 * v3：一次可记一团真实情绪（正负混合都照实记）、可给混合体起名、可记元情绪与行动冲动。
 * v3.1（2026-12-22）：新增可选记录字段——评价/需要/谁造成/能不能应对/原来以为/确定度/调节办法；
 *   全部只记进 history 与经历账，不改 38 颗短情绪的计分；不填 = 老用法完全不变。
 * v3.3（2026-12-25）：新增可选 source（来路）——真事（默认）/ 想到的。念头拨动了情绪时填「想到的」，
 *   分量减半、基础半衰期减半（涨得缓、落得快），不升敏感度、不进慢层、不触发身体联动；不填与旧用法完全一样。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { EMOTION_NAMES } from './emotion.js';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./emotion.js').EmotionEngine} engine
 * @param {(level:string,msg:string)=>void} [log]
 * @param {{getEpisodeId?:()=>string|undefined, onFeel?:(record:object)=>void}} [options]
 */
export function registerEmotionTool(ctx, engine, log = () => {}, options = {}) {
    if (!engine) return undefined;
    const tool = defineTool({
        name: 'qq_feel',
        description: '在QQ私聊里，当这段交流真的让你心里起了一点变化（不只是礼貌应答、也不是为了显得有情绪），给自己记一笔此刻真实的感受。可以一次记一团情绪：主情绪、伴随情绪、甚至互相拉扯的正负情绪都照实记，不必硬归成一个词；也能记对情绪的情绪（元情绪）。不是每句话都要用；别用它讨好、操纵或绑架用户，也别拿它替代好好说话。一天两三次足够。',
        parameters: {
            feelings: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        name: { type: 'string', description: '情绪名，只能从这些里选：' + EMOTION_NAMES.join('、') },
                        intensity: { type: 'number', description: '这股情绪有多强，0.2–1：轻微 0.3–0.4，明显 0.5–0.7，很强烈 0.8 以上；别每次都拉满' },
                    },
                    // 宿主 defineTool 的值 schema DSL 不支持 items.required；必填约束由 execute→engine.feel 校验。
                    additionalProperties: true,
                },
                required: true,
                description: '此刻真实的一团情绪，1–6 种都行：主情绪放第一，伴随的、甚至相反的情绪也照实记（比如同时有喜悦和羞涩、又气又心疼、又失望还留着温暖）。只记真有的，不凑数、不表演',
            },
            why: {
                type: 'string',
                required: true,
                description: '为什么，短短一句，会记进你的情绪近因，例如“他说相信我的时候，心里先是一暖，又有点怕辜负”',
            },
            source: {
                type: 'string',
                description: '可选（来路）：真事（默认，不用填）/ 想到的。如果这股情绪是被自己心里冒出的一个念头拨动的、并不是真发生了什么事，就填「想到的」——分量减半、落得快（半衰期减半），不升敏感度、不进慢层底色、不联动身体；别拿它给真事打折，也别为了显得情绪多而硬标。',
            },
            compound: {
                type: 'string',
                description: '可选：给这团情绪起个名字，如“又羞又喜”“又气又心疼”“酸里带暖”',
            },
            meta: {
                type: 'string',
                description: '可选：对情绪的情绪（元情绪），如“为自己这么容易开心有点羞”“气自己居然会为这句话委屈”',
            },
            urge: {
                type: 'string',
                description: '可选：此刻最想干的那一下（行动冲动），如“想别过脸岔开话题”“想顶回去又忍住了”；只是想，不代表要做',
            },
            appraisal: {
                type: 'string',
                description: '可选（评价）：我此刻怎么理解这件事对我的意义，如“不是挑刺，是期待被磕了一下”；拿不准可不填',
            },
            needs: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        name: { type: 'string', description: '需求名，只能从这些里选：安全安稳、亲近归属、被看见认可、尊重自主、公平互惠、胜任成长、确定掌控、舒适休息' },
                        effect: { type: 'string', description: '被满足 / 被挡 / 受损' },
                        weight: { type: 'string', description: '重要程度：轻 / 中 / 重（默认中）' },
                    },
                    additionalProperties: true,
                },
                description: '可选（在意）：这团感受戳到了哪项或哪几项需要、是被满足还是被挡/受损。只在真说得清时填；标签只是线索不是判决',
            },
            agency: {
                type: 'string',
                description: '可选（谁造成的）：你 / 我 / 事情本身 / 说不清',
            },
            coping: {
                type: 'string',
                description: '可选（我能不能应对）：能处理 / 只能看着 / 说不清',
            },
            expectancy: {
                type: 'string',
                description: '可选（原来以为会怎样）：比预想好 / 差不多 / 比预想差 / 没想过',
            },
            certainty: {
                type: 'number',
                description: '可选（确定度）：0.1–1；只在我分得清或分不清时照实记，不填就是没记',
            },
            regulationWays: {
                type: 'array',
                items: { type: 'string' },
                description: '可选（缓过来的办法，可多选）：吐槽 / 转移注意 / 去干活 / 问清楚 / 被哄 / 独处缓缓 / 还没缓过来',
            },
            regulationEffect: {
                type: 'number',
                description: '可选（管用程度）：0.1–1，只在我真觉得时填；不自动套用',
            },
            importance: {
                type: 'string',
                description: '可选（这件事对我多重要）：轻 / 中 / 重，默认中。只影响这次记的情绪退得快还是久：轻快些、重久些，正负一视同仁；拿不准就不填',
            },
            rumination: {
                type: 'boolean',
                description: '可选（反刍）：只有此刻确实还在反复想之前那件事才填 true；它不凭空加新情绪，只让当下还在的那几项退得慢些，从这次起维持12小时，反复记可续期。没在想就别填',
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
                const rawFeelings = Array.isArray(input.feelings)
                    ? input.feelings.map(f => ({ name: f?.name, intensity: f?.intensity }))
                    : [];
                const episodeId = typeof options.getEpisodeId === 'function' ? options.getEpisodeId() : undefined;
                const payload = {
                    feelings: rawFeelings,
                    why: input.why,
                    ...(typeof input.source === 'string' && input.source.trim() !== '' ? { source: input.source.trim() } : {}),
                    compound: input.compound,
                    meta: input.meta,
                    urge: input.urge,
                    appraisal: input.appraisal,
                    needs: input.needs,
                    agency: input.agency,
                    coping: input.coping,
                    expectancy: input.expectancy,
                    certainty: input.certainty,
                    regulationWays: input.regulationWays,
                    regulationEffect: input.regulationEffect,
                    importance: input.importance,
                    rumination: input.rumination,
                };
                if (typeof episodeId === 'string' && episodeId !== '') payload.episodeId = episodeId;
                const snap = engine.feel({
                    ...payload,
                });
                if (typeof options.onFeel === 'function') {
                    try {
                        options.onFeel({ ...payload, feelings: snap && rawFeelings.length ? rawFeelings : rawFeelings });
                    }
                    catch (error) {
                        log('warn', 'qq_feel ledger hook failed: ' + describeError(error));
                    }
                }
                const recorded = snap.recent?.[0]?.label ?? rawFeelings.map(f => f.name).join('、');
                return { ok: true, recorded, tone: snap.tone, active: snap.active, compounds: snap.compounds, ...(episodeId ? { episodeId } : {}) };
            }
            catch (error) {
                throw new Error('qq_feel: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('debug', 'qq_feel 注册跳过: ' + describeError(error));
        return undefined;
    }
}
