/**
 * qq_lookout — 「瞭望」预测小模块 v0（小名「望一眼」；2026-12-23，手动试）的 QQ 专属工具。
 * 只挂在 QQ 渠道 agent scope。四个动作：望一眼 / 对账 / 待对账 / 看一笔。
 * 只是参考，不替我做主、不替用户做主；不拿来算计、讨好谁。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./lookout.js').LookoutJournal} journal
 * @param {(level:string,msg:string)=>void} [log]
 * @param {{getChatId?:()=>string|undefined, getEpisodeId?:()=>string|undefined, onPredicted?:(r:object)=>void, onReviewed?:(r:object)=>void}} [options]
 */
export function registerLookoutTool(ctx, journal, log = () => {}, options = {}) {
    if (!journal) return undefined;
    const tool = defineTool({
        name: 'qq_lookout',
        description: '「瞭望」预测小模块 v0（小名「望一眼」，日常可用）。不替我做主：要开口、要动手，又拿不准或事比较重时，抬眼看一眼眼前一步；日常里要答应一件事、要提个建议或说句重的、想不好现在说还是先不说，也能望一眼。记下眼前现状和最多三种走向（各带「很稳／大概／拿不准」和理由）；回完前或事后想起来，顺手拿真实发生的事对账（准／偏／说不清，偏在哪）。不自动预测、不内耗、不拿来算计或讨好谁。',
        parameters: {
            action: {
                type: 'string', required: true,
                description: '要做的事：望一眼 / 对账 / 待对账 / 看一笔',
            },
            situation: { type: 'string', description: '望一眼时用：眼前现状——什么场合、用户刚说了什么、气氛怎样、我此刻什么心情' },
            memory: { type: 'string', description: '可选：用到了哪些旧事/旧结论当依据（用 qq_memory 取用来的）；没有旧事就写「依据不足」，不硬编' },
            memoryRefs: { type: 'array', items: { type: 'string' }, description: '可选：依据的记忆箱编号（事件 ev-… / 结论 con-… / 原料 raw-…）' },
            outlooks: {
                type: 'array',
                items: {
                    type: 'object',
                    properties: {
                        path: { type: 'string', description: '一条眼前一步的走向：这话说出去/这一步做了之后，紧接着可能怎样' },
                        likelihood: { type: 'string', description: '把握：很稳 / 大概 / 拿不准' },
                        why: { type: 'string', description: '凭什么这么猜（依据；没有就老实写依据不足）' },
                    },
                    additionalProperties: true,
                },
                description: '望一眼时用：1–3 条走向（最多两三种，别推太远）',
            },
            decision: { type: 'string', description: '可选：然后挑一个最稳、最像我会选的——打算怎么做 / 先不说 / 等等再讲 / 换个说法' },
            heMightUnderstand: { type: 'string', description: '可选·三问之一：这话他大概会怎么理解' },
            canBear: { type: 'string', description: '可选·三问之一：这么做的后果我担不担得起' },
            willingToAccept: { type: 'string', description: '可选·三问之一：哪个后果是我愿意接受的' },
            id: { type: 'string', description: '对账/看一笔时用：预判编号（形如 lookout-20261223-093000-01）' },
            verdict: { type: 'string', description: '对账时用：准 / 偏 / 说不清（只看预判对不对得上真实发生的事）' },
            note: { type: 'string', description: '对账时用：照着真实发生的事写一句为什么这么评、偏在哪' },
            lesson: { type: 'string', description: '可选：这次对账学到了什么（回流当新经验；不因为一次偶然就当永远如此）' },
            limit: { type: 'number', description: '可选：待对账时最多列几笔（默认最近 10 笔）' },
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
                const autoChat = typeof options.getChatId === 'function' ? options.getChatId() : undefined;
                const autoEpisode = typeof options.getEpisodeId === 'function' ? options.getEpisodeId() : undefined;
                if (action === '望一眼' || action === 'record') {
                    const recorded = journal.record({
                        chatId: autoChat, situation: input.situation, outlooks: input.outlooks, memory: input.memory,
                        memoryRefs: input.memoryRefs, decision: input.decision,
                        heMightUnderstand: input.heMightUnderstand, canBear: input.canBear, willingToAccept: input.willingToAccept,
                        episodeId: typeof input.episodeId === 'string' && input.episodeId !== '' ? input.episodeId : autoEpisode,
                    });
                    try { options.onPredicted?.(recorded); } catch (error) { log('warn', 'lookout onPredicted failed: ' + describeError(error)); }
                    return recorded;
                }
                if (action === '对账' || action === 'review') {
                    const reviewed = journal.review({ id: input.id, verdict: input.verdict, note: input.note, lesson: input.lesson });
                    try { options.onReviewed?.(reviewed); } catch (error) { log('warn', 'lookout onReviewed failed: ' + describeError(error)); }
                    return reviewed;
                }
                if (action === '待对账' || action === 'pending' || action === 'list') {
                    const all = journal.pending({ chatId: autoChat });
                    const shown = all.slice(-Math.max(1, Math.min(20, Number(input.limit) || 10))).reverse();
                    return { ok: true, count: all.length, pending: shown };
                }
                if (action === '看一笔' || action === 'detail') {
                    const one = journal.detail(input.id);
                    if (one === undefined) throw new Error('没找到这笔预判：' + (input.id ?? '（没给编号）'));
                    return { ok: true, prediction: one };
                }
                throw new Error('action 只能是：望一眼 / 对账 / 待对账 / 看一笔');
            }
            catch (error) {
                throw new Error('qq_lookout: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('warn', 'qq_lookout register failed: ' + describeError(error));
        return undefined;
    }
}
