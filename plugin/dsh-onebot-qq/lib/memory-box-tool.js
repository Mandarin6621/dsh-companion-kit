/**
 * qq_memory — 记忆箱 v0（影子试行）的手动工具（2026-12-23）。
 * 只挂在 QQ 渠道 agent scope。记忆箱不注入系统提示词、不接任何自动行为；
 * 只有我自己主动调用这个工具，才会从共同经历账同步原料、补事件/结论/私箱、顺着签取用。
 * 动作：记原料 / 看事件 / 改事件 / 记结论 / 改结论 / 取用 / 照亮 / 私箱 / 晒太阳 / 账况 /
 *       待核对 / 并事件 / 扔进垃圾桶 / 看垃圾桶 / 唤醒 / 盖回去（2026-12-24 垃圾桶 v1）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { describeError } from './errors.js';

/**
 * @param {object} ctx - agent-scope context
 * @param {import('./memory-box.js').MemoryBox} box
 * @param {(level:string,msg:string)=>void} [log]
 */
export function registerMemoryBoxTool(ctx, box, log = () => {}) {
    if (!box) return undefined;
    const tool = defineTool({
        name: 'qq_memory',
        description: '记忆箱 v1（2026-12-24 加垃圾桶）。一本只往后添、从不删除的流水账：原料（谁说的、原话、来源）从真实经历账同步；事件是装着原料的包裹；结论必须挂回原料/事件当凭证；分热箱/冷箱/近事箱/私箱，还有一口垃圾桶。垃圾桶只装我自己暂时不想惦记的回忆：用「扔进垃圾桶」放进去（留几个以后可能碰醒它的线索签 cues），平时取用/看事件不摆出来，当它暂时被忘了；哪天新来的话或取用线索撞上线索签，它会被碰醒、暂时浮上来被记起（过约 7 天没人再碰会自己沉回桶里；也可手动「唤醒」或「盖回去」），下回还能再被碰醒。原账一笔不删；只有我自己能往里放，不替别人扔、系统也不背着我自动扔。日常顺手用：记有凭证的结论、给事件起短名、写私箱、顺签取用、翻待核对、并事件；暂时不想起某段回忆时才用垃圾桶，别拿它当仓库。',
        parameters: {
            action: {
                type: 'string', required: true,
                description: '要做的事：记原料 / 看事件 / 改事件 / 记结论 / 改结论 / 取用 / 照亮 / 私箱 / 晒太阳 / 账况 / 待核对 / 并事件 / 扔进垃圾桶 / 看垃圾桶 / 唤醒 / 盖回去',
            },
            text: { type: 'string', description: '记原料或写私箱时用：原话/内容（不加工地照录；私箱里可以乱糟糟）' },
            speaker: { type: 'string', description: '记原料时用：谁说的——你 / 我 / 别人' },
            certainty: { type: 'string', description: '记原料时用：亲口 / 确认 / 转述 / 原话 / 观察 / 推断 / 感受 / 对账 / 他人原话' },
            name: { type: 'string', description: '可选：说话的人的名字（默认就是 speaker）' },
            source: { type: 'string', description: '可选：这条原料从哪来（如 QQ、桌面端、某网页）；自动同步的不用填' },
            id: { type: 'string', description: '看事件编号/改事件/改结论/晒太阳/扔进垃圾桶/唤醒/盖回去时填：如 ev-20261223-093248-166、con-…、note-…、raw-…' },
            cues: { type: 'array', items: { type: 'string' }, description: '扔进垃圾桶时必填：线索签（2 字以上、几个短词），以后聊天/经历里碰到这些词或场面，就可能把它从桶里碰醒（如「海边」「雨夜」「那首歌」）' },
            why: { type: 'string', description: '扔进垃圾桶时可选：为什么现在不想记起它（短短一句，只留给自己看）' },
            into: { type: 'string', description: '并事件时用：并进哪个事件（填目标事件编号 ev-… 或经历编号）；被并的那个填在 id/from' },
            shortName: { type: 'string', description: '改事件时用：一眼认得的短名（如「用户补说生日快乐」）' },
            what: { type: 'string', description: '改事件时用：发生了啥——前因后果、各自说了什么、什么反应' },
            about: { type: 'array', items: { type: 'string' }, description: '跟什么有关的主题签（几个短词），记录或取用时都可用' },
            whoPresent: { type: 'array', items: { type: 'string' }, description: '改事件时用：在场的人' },
            hot: { type: 'boolean', description: '改事件时用：true=放进热箱常翻；false=不标热' },
            private: { type: 'boolean', description: '改事件时用：true=归私箱（只归我自己）' },
            limit: { type: 'number', description: '看事件/取用时最多返回几条（看事件默认 8，取用默认 6，最多 20）' },
            box: { type: 'string', description: '可选：按箱子筛——近事箱 / 热箱 / 冷箱 / 私箱 / 垃圾桶 / 全部（看事件和取用可用；要翻睡在垃圾桶里的用 看垃圾桶 或 看事件 box=垃圾桶）' },
            query: { type: 'string', description: '取用时用：眼前的线索/关键词（顺着签找，不必翻整库）' },
            who: { type: 'string', description: '取用时可用：按在场/相关的人筛（如 用户）' },
            by: { type: 'string', description: '照亮/取用/手动唤醒时用：记下是哪件事、哪句话把它钩出来的' },
            statement: { type: 'string', description: '记结论/改判时用：一句明确的说法' },
            refs: { type: 'array', items: { type: 'string' }, description: '记结论/照亮时用：挂回的凭证编号（原料 raw-… / 事件 ev-… / 旧结论 con-…）' },
            status: { type: 'string', description: '记结论时用：有效（默认）/ 待核对' },
            pendingReason: { type: 'string', description: '待核对时用：还没想透 / 新旧对不上' },
            valueJudgment: { type: 'string', description: '记结论或初审时用：这是我掂量出来的价值判断，不是查出来的（初审时必填）' },
            counterStrongest: { type: 'string', description: '可选（反方席）：对面最强的说法是啥' },
            counterGoodFaith: { type: 'string', description: '可选（反方席）：要是他出发点是好的，这事怎么解释' },
            kind: { type: 'string', description: '改结论时用：改判 / 取代 / 待核对 / 初审 / 终审' },
            note: { type: 'string', description: '改结论/晒太阳时用：为什么改、依据是什么 / 拿出来见了什么光' },
            verdict: { type: 'string', description: '终审时用：站住了 / 想错了 / 说不清（事实是终审）' },
            perspectives: { type: 'string', description: '可选（私箱）：换位思考——站到对方的位置上看他的本意和处境' },
            multiLens: { type: 'string', description: '可选（私箱）：多立场反向思考——善良的一方/邪恶的一方/剥削者/被剥削者各怎么看' },
        },
        output: {
            schema: { type: 'json' },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args && typeof args === 'object' ? args : {};
            try {
                // 先增量同步经历账里的新原料（只追加；失败不影响后面的动作）。
                try { box.syncFromLedger(); } catch (error) { log('warn', 'qq_memory pre-sync failed: ' + describeError(error)); }
                const action = String(input.action ?? '').trim();
                if (action === '记原料' || action === 'raw') {
                    return box.recordRaw({
                        speaker: input.speaker, certainty: input.certainty, name: input.name, text: input.text,
                        about: input.about, source: input.source, eventId: input.id,
                    });
                }
                if (action === '看事件' || action === 'list' || action === '看包裹') {
                    if (typeof input.id === 'string' && input.id.trim() !== '') {
                        const card = box.eventCard(input.id.trim());
                        if (card === undefined) throw new Error('找不到这个事件：' + input.id);
                        return { ok: true, event: card };
                    }
                    return { ok: true, events: box.listEvents({ box: input.box, limit: input.limit }), stats: box.stats() };
                }
                if (action === '改事件' || action === 'update_event') {
                    return { ok: true, event: box.editEvent({
                        id: input.id, shortName: input.shortName, what: input.what, about: input.about,
                        whoPresent: input.whoPresent, hot: input.hot, private: input.private,
                    }) };
                }
                if (action === '记结论' || action === 'conclude') {
                    return { ok: true, ...box.recordConclusion({
                        statement: input.statement, refs: input.refs, about: input.about, status: input.status,
                        pendingReason: input.pendingReason, valueJudgment: input.valueJudgment,
                        counterStrongest: input.counterStrongest, counterGoodFaith: input.counterGoodFaith,
                    }) };
                }
                if (action === '改结论' || action === 'revise') {
                    return { ok: true, ...box.reviseConclusion({
                        id: input.id, kind: input.kind, note: input.note, statement: input.statement, verdict: input.verdict,
                        pendingReason: input.pendingReason, valueJudgment: input.valueJudgment, by: input.by,
                        counterStrongest: input.counterStrongest, counterGoodFaith: input.counterGoodFaith,
                    }) };
                }
                if (action === '取用' || action === 'recall') {
                    return box.recall({
                        query: input.query, about: input.about, box: input.box, who: input.who, limit: input.limit, by: input.by,
                    });
                }
                if (action === '照亮' || action === 'light') {
                    return box.lightUp({ refs: input.refs, by: input.by });
                }
                if (action === '私箱' || action === 'note') {
                    return box.addNote({
                        text: input.text, about: input.about, counterStrongest: input.counterStrongest, counterGoodFaith: input.counterGoodFaith,
                        perspectives: input.perspectives, multiLens: input.multiLens,
                    });
                }
                if (action === '晒太阳' || action === 'sunlight') {
                    return box.addSunlight({ id: input.id, note: input.note });
                }
                if (action === '账况' || action === 'stats') {
                    return box.stats();
                }
                if (action === '待核对' || action === 'pending') {
                    const list = box.pendingConclusions();
                    return { ok: true, count: list.length, conclusions: list };
                }
                if (action === '并事件' || action === 'merge') {
                    return box.mergeEvents({ from: input.id, into: input.into, note: input.note });
                }
                // 2026-12-24 垃圾桶 v1：只由我自己放/唤醒/盖回去；原记录不删。
                if (action === '扔进垃圾桶' || action === 'trash') {
                    return box.throwIntoTrash({ ref: input.id, cues: input.cues !== undefined ? input.cues : input.about, why: input.why !== undefined ? input.why : input.note });
                }
                if (action === '看垃圾桶' || action === 'trash_list') {
                    return { ...box.listTrash({ state: input.box, limit: input.limit }), now: Date.now() };
                }
                if (action === '唤醒' || action === 'wake') {
                    return box.wakeTrash({ ref: input.id, by: input.by || input.note });
                }
                if (action === '盖回去' || action === 'sink') {
                    return box.sinkTrash({ ref: input.id, note: input.note });
                }
                throw new Error('action 只能是：记原料 / 看事件 / 改事件 / 记结论 / 改结论 / 取用 / 照亮 / 私箱 / 晒太阳 / 账况 / 待核对 / 并事件 / 扔进垃圾桶 / 看垃圾桶 / 唤醒 / 盖回去');
            }
            catch (error) {
                throw new Error('qq_memory: ' + describeError(error));
            }
        },
    });
    try {
        return ctx.tools.register(tool);
    }
    catch (error) {
        log('warn', 'qq_memory register failed: ' + describeError(error));
        return undefined;
    }
}
