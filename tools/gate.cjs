#!/usr/bin/env node
/**
 * 表达关（expression gate）的判断小账：查看、待对账、统计（只读，不改任何记录、不改情绪）。
 * 数据源：经历账 <dataDir>/experience/ledger.jsonl 里的 gate.* 事件（可用配置覆盖）。
 * 用法：
 *   node gate.cjs recent [--n 5] [--json]
 *   node gate.cjs pending [--json]
 *   node gate.cjs show <小账编号>
 *   node gate.cjs stats [--json]
 * 依赖：插件层 gate.js 的 GateJournal；账本路径由 COMPANION_LEDGER_FILE 或 config.json 的 paths.ledgerFile 指定。
 */
const { loadConfig } = require('./lib/config.cjs');
const { loadPlugin } = require('./lib/plugin.cjs');

function usage() {
  console.log([
    '表达关（expression gate）判断小账查看工具（只读）',
    '用法：',
    '  node gate.cjs recent [--n 5] [--json]',
    '  node gate.cjs pending [--json]',
    '  node gate.cjs show <小账编号> [--json]',
    '  node gate.cjs stats [--json]',
    '  node gate.cjs --help',
    '配置：COMPANION_LEDGER_FILE、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

function lagText(ms) {
    const abs = Math.max(0, Number(ms) || 0);
    if (abs < 1000) return '不到 1 秒';
    if (abs < 60 * 1000) return '约 ' + Math.round(abs / 1000) + ' 秒';
    if (abs < 3600 * 1000) return '约 ' + Math.round(abs / 60000) + ' 分钟';
    if (abs < 24 * 3600 * 1000) return '约 ' + (Math.round(abs / 360000) / 10) + ' 小时';
    return '约 ' + Math.round(abs / 86400000) + ' 天';
}
function howText(how) {
    if (how === 'new_episode') return '接着发来新的一段';
    if (how === 'response') return '回应你上一句';
    if (how === 'continuation') return '在同一段里又补了一句';
    if (how === 'steered') return '在任务中插话';
    return '发来';
}
function fmtDecision(p, full) {
    const lines = [];
    lines.push(`── ${p.id}  ${p.localTime || p.at}`);
    lines.push(`   判断：${p.choice}（${p.choiceMeaning}）  把握 ${p.confidence}`);
    lines.push(`   为什么：${p.why}`);
    if (p.read) lines.push(`   读到：${p.read}`);
    if (p.impulse) lines.push(`   冲动：${p.impulse}`);
    if (p.episodeId) lines.push(`   经历：${p.episodeId}`);
    const ob = p.observed || {};
    if (ob.nextInbound) {
        lines.push(`   后来：${lagText(ob.nextInbound.lagMs)}后，对方${howText(ob.nextInbound.how)}「${ob.nextInbound.text || '（非文字）'}」`);
    } else {
        lines.push('   后来：还没有对方的下一条消息（不回不算错，这一笔先挂着）');
    }
    if (ob.consistent) {
        if (p.choice === '回') {
            lines.push(`   实际：${ob.firstSpeakBeforeNext ? '随后说了「' + ob.firstSpeakBeforeNext.preview + '」' : '后来开了口'}，和「回」对得上`);
        } else {
            lines.push(`   实际：在对方下一条之前没开口，和「${p.choice}」对得上`);
        }
    } else if (p.choice === '回') {
        lines.push('   实际：记的是「回」，可后来没见你先开口（也许这次没发出去）——和账上对不上');
    } else {
        lines.push(`   实际：记的是「${p.choice}」，可在对方下一条之前你先开了口「${ob.firstSpeakBeforeNext ? ob.firstSpeakBeforeNext.preview : ''}」——和账上对不上`);
    }
    if (p.review) lines.push(`   对账：${p.review.verdict} —— ${p.review.note}`);
    else lines.push('   对账：（还没对）');
    if (full && Array.isArray(p.reviews) && p.reviews.length > 1) {
        for (const r of p.reviews) lines.push(`   历史改判：${r.at} ${r.verdict} —— ${r.note}`);
    }
    return lines.join('\n');
}

(async () => {
    const rawArgs = process.argv.slice(2);
    if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

    const cfg = loadConfig();
    const { GateJournal } = await loadPlugin(cfg, 'gate.js');
    const journal = new GateJournal({ file: cfg.paths.ledgerFile });
    const args = cfg.args;
    const cmd = args[0] || 'recent';
    const json = args.includes('--json');
    if (cmd === 'recent') {
        const i = args.indexOf('--n');
        const n = i >= 0 ? Math.max(1, Number(args[i + 1]) || 5) : 5;
        const list = journal.recent({ limit: n });
        if (json) { console.log(JSON.stringify(list, null, 2)); return; }
        if (list.length === 0) { console.log('判断小账还是空的——拿不准或特意等、特意收住时才会记，不是每条都记。'); return; }
        for (const p of list) { console.log(fmtDecision(p, false)); console.log(''); }
    } else if (cmd === 'pending') {
        const list = journal.pending();
        if (json) { console.log(JSON.stringify(list, null, 2)); return; }
        if (list.length === 0) { console.log('没有待对账的小账。'); return; }
        console.log(`待对账 ${list.length} 笔（只列事实，对账时只看读得准不准、分寸合不合适）：\n`);
        for (const p of list) { console.log(fmtDecision(p, false)); console.log(''); }
    } else if (cmd === 'show') {
        const key = (args[1] || '').trim();
        const pres = journal.detail(key);
        if (!pres) { console.log('没找到这笔判断小账：' + (key || '（没给编号）')); process.exitCode = 1; return; }
        if (json) { console.log(JSON.stringify(pres, null, 2)); return; }
        console.log(fmtDecision(pres, true));
    } else if (cmd === 'stats') {
        const s = journal.stats();
        if (json) { console.log(JSON.stringify(s, null, 2)); return; }
        if (s.total === 0) { console.log('判断小账还是空的——拿不准或特意等、特意收住时才会记，不是每条都记。'); return; }
        console.log('表达关判断小账（只读）');
        console.log(`共记了 ${s.total} 笔：回 ${s.byChoice['回'] || 0} / 等 ${s.byChoice['等'] || 0} / 收 ${s.byChoice['收'] || 0}`);
        console.log(`已对账 ${s.reviewed} 笔：准 ${s.byVerdict['准'] || 0} / 偏 ${s.byVerdict['偏'] || 0} / 说不清 ${s.byVerdict['说不清'] || 0}；还没对账 ${s.pending} 笔`);
        console.log('提醒：这里不算「回复率」，不拿对方回没回当成绩；只看读得准不准、诚不诚实、分寸合不合适。');
    } else {
        usage();
        process.exitCode = 2;
    }
})().catch((error) => {
    console.error('gate.cjs 出错了：' + String(error && error.message ? error.message : error));
    process.exitCode = 1;
});
