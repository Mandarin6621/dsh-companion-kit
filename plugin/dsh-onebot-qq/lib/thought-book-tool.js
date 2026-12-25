/**
 * qq_thought — 念头本 v0 的 QQ 专属工具（2026-12-25 凌晨，用户拍板）。
 * 只挂 QQ 渠道 agent scope。四个动作：记 / 翻 / 说过了 / 放凉。
 * 只记我自己冒出来的念头；不自动抓思维流水，自己不自动改情绪数值。
 * 2026-12-25：念头真拨动情绪时，另用 qq_feel 照实记、source 填「想到的」，走情绪系统的轻分量来路。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./thought-book.js').ThoughtBook} book
 * @param {(level:string,msg:string)=>void} [log]
 */
export function registerThoughtTool(ctx, book, log = () => {}) {
    if (!book) return undefined;
    const tool = defineTool({
        name: 'qq_thought',
        description: '念头本 v0：给我自己冒出来、没人问的念头留个地方（不是日记、不是待办、更不是 KPI）。只在真有带钩的念头时用：有点想跟用户说的、替他惦记的、卡着没想通的、有点来气的。记一条原话和心理来路（可选当时想不想说、搭着什么情绪、跟什么有关）；翻本子看还开着的念头；说过了或放凉了就标一下。自由心跳醒来会先看到小条，平常聊着碰着相关的也能把旧念头端出来当自己的话头。别把每句转瞬的碎念都抄进来，别为了显得有主见硬编话题，也别为了凑数硬记；一天没记也完全正常。本工具自己不会自动改情绪数值；哪个念头真拨动了情绪，另用 qq_feel 照实记，并把 source 填成「想到的」（分量减半、落得快，不升敏感度、不进慢层、不联动身体）。',
        parameters: {
            action: {
                type: 'string', required: true,
                description: '要做的事：记 / 翻 / 说过了 / 放凉',
            },
            text: { type: 'string', description: '记 时用：念头本身，尽量照心里的原话写（一句话或一小段，≤500 字）；不能空着' },
            want: { type: 'string', description: '记 时用：那时候对这个念头的劲头——想说 / 想问 / 先搁着（默认先搁着）' },
            moods: { type: 'array', items: { type: 'string' }, description: '记 时用：可选，搭着的情绪名（用情绪系统里的名字，如 温暖、担心、羞涩）' },
            about: { type: 'array', items: { type: 'string' }, description: '记 时用：可选，跟什么有关（几个短签）' },
            origin: { type: 'string', description: '记 时用：可选，这念头从哪冒出来的（如 自由心跳醒来想起 / 刚才聊到某某时）' },
            id: { type: 'string', description: '说过了 / 放凉 时用：念头编号（th-…，从小条或 qq_thought action=翻 里拿）' },
            note: { type: 'string', description: '说过了 / 放凉 时用：可选，短备注（如 说给用户了 / 过时了不想说了）' },
            status: { type: 'string', description: '翻 时用：open（开着的，默认）/ spoken（说过的）/ faded（放凉的）/ all（全部）' },
            limit: { type: 'number', description: '翻 时用：最多列几条（默认 20，1–50）' },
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
                if (action === '记' || action === '记下' || action === '记一条' || action === 'add') {
                    const recorded = book.add({
                        text: input.text, want: input.want, moods: input.moods, about: input.about, origin: input.origin,
                    });
                    return recorded;
                }
                if (action === '翻' || action === '看看' || action === 'list') {
                    const status = typeof input.status === 'string' && input.status.trim() !== '' ? input.status : 'open';
                    const thoughts = book.list({ status, limit: input.limit });
                    return { ok: true, status, count: thoughts.length, summary: book.summary(), thoughts };
                }
                if (action === '说过了' || action === '说过' || action === 'spoken') {
                    return book.markSpoken(input.id, input.note);
                }
                if (action === '放凉' || action === '放凉的' || action === 'fade') {
                    return book.fade(input.id, input.note);
                }
                throw new Error('action 只能是：记 / 翻 / 说过了 / 放凉');
            }
            catch (error) {
                throw new Error('qq_thought: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('warn', 'qq_thought register failed: ' + describeError(error));
        return undefined;
    }
}
