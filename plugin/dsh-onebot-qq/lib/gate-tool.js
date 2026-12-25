/**
 * qq_gate — 表达关 v0（小名「分寸」）的判断小账工具（2026-12-22）。
 * 只挂在 QQ 渠道 agent scope。三个动作：
 *   - 记一笔：拿不准该回、该等还是该收，或特意选择沉默/收住时，记下选择、把握、为什么。
 *   - 对账：事后拿真实发生的事回看这笔判断（准 / 偏 / 说不清 + 一句依据）。
 *   - 待对账：列出还没对过账的小账和它们后来真实发生的事。
 * 只记判断，不改任何情绪数值；不拿「用户回没回」当成绩。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./gate.js').GateJournal} journal
 * @param {(level:string,msg:string)=>void} [log]
 * @param {{getChatId?:()=>string|undefined, getEpisodeId?:()=>string|undefined}} [options]
 */
export function registerGateTool(ctx, journal, log = () => {}, options = {}) {
    if (!journal) return undefined;
    const tool = defineTool({
        name: 'qq_gate',
        description: '表达关 v0（小名「分寸」）的判断小账，日常里就能用。不是每条都要记，但别让心里的犹豫白白溜走：拿不准该回、该等还是该收，想贫一句又咽回去，想问又先忍住，觉得他话没说完先等下文，或特意选择沉默/先收住时，给自己记一笔（回的/等的/收的、把握几分、为什么）；事后拿真实发生的事对账。它只记判断、不改情绪数值；对账只看读得准不准、诚不诚实、分寸合不合适，不拿用户回没回当成绩。',
        parameters: {
            action: {
                type: 'string',
                required: true,
                description: '要做的事：记一笔 / 对账 / 待对账',
            },
            choice: {
                type: 'string',
                description: '记一笔时用：回（现在就回）/ 等（先不回，等他往下说）/ 收（心里想说，先收住不说）',
            },
            confidence: {
                type: 'number',
                description: '记一笔时用：把握几分，0.1–1，拿不准就低些',
            },
            why: {
                type: 'string',
                description: '记一笔时用：为什么这么判，短短一句，如“他像话没说完，先等下文”“这口气不该撒给他，先收住”',
            },
            read: {
                type: 'string',
                description: '可选：我读到的意思 / 他此刻的状态，如“他有点累了，不是针对我”',
            },
            impulse: {
                type: 'string',
                description: '可选：当时心里真实的冲动（想立刻解释、想顶回去、想撒娇…）；只是如实记下，不代表要做',
            },
            id: {
                type: 'string',
                description: '对账时用：小账编号（记一笔后会返回，形如 gate-20261222-150312-01）',
            },
            verdict: {
                type: 'string',
                description: '对账时用：回头看这次判断是 准 / 偏 / 说不清（只看读准没、分寸，不看用户回没回）',
            },
            note: {
                type: 'string',
                description: '对账时用：为什么这么评，照着真实发生的事说，短短一句',
            },
            episodeId: {
                type: 'string',
                description: '可选：关联的经历编号；不填自动挂到当前这场交流',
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
                const autoChat = typeof options.getChatId === 'function' ? options.getChatId() : undefined;
                const autoEpisode = typeof options.getEpisodeId === 'function' ? options.getEpisodeId() : undefined;
                if (action === '记一笔' || action === 'record') {
                    const episodeId = typeof input.episodeId === 'string' && input.episodeId !== '' ? input.episodeId : autoEpisode;
                    return journal.record({
                        chatId: autoChat, choice: input.choice, confidence: input.confidence, why: input.why,
                        read: input.read, impulse: input.impulse, episodeId,
                    });
                }
                if (action === '对账' || action === 'review') {
                    return journal.review({ id: input.id, verdict: input.verdict, note: input.note });
                }
                if (action === '待对账' || action === 'pending' || action === 'list') {
                    const all = journal.pending({ chatId: autoChat });
                    const shown = all.slice(-10).reverse();
                    return { ok: true, count: all.length, pending: shown };
                }
                throw new Error('action 只能是：记一笔 / 对账 / 待对账');
            }
            catch (error) {
                throw new Error('qq_gate: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('warn', 'qq_gate register failed: ' + describeError(error));
        return undefined;
    }
}
