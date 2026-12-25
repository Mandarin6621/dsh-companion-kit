#!/usr/bin/env node
/**
 * 查询共同经历账（ledger，只读）。本脚本只读 JSONL 文件，不依赖插件层模块。
 * 用法：
 *   node ledger.cjs recent [--n 5]
 *   node ledger.cjs show <经历编号>
 *   node ledger.cjs audit [--date YYYY-MM-DD]
 *   node ledger.cjs stats
 * 数据：<dataDir>/experience/ledger.jsonl 与 <dataDir>/emotion/v3/history.jsonl（可用配置覆盖）。
 */
const fs = require('node:fs');
const { loadConfig } = require('./lib/config.cjs');
const { localDate: localDateAt, localTime: localTimeAt } = require('./lib/time.cjs');

function usage() {
  console.log([
    '共同经历账（ledger）查询工具（只读，不依赖插件层）',
    '用法：',
    '  node ledger.cjs recent [--n 5]',
    '  node ledger.cjs show <经历编号>',
    '  node ledger.cjs audit [--date YYYY-MM-DD]',
    '  node ledger.cjs stats',
    '  node ledger.cjs --help',
    '配置：COMPANION_DATA_DIR、COMPANION_LEDGER_FILE、COMPANION_EMOTION_HISTORY，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function groupByEpisode(records) {
  const map = new Map();
  for (const r of records) {
    if (!r || typeof r.episodeId !== 'string') continue;
    if (!map.has(r.episodeId)) map.set(r.episodeId, []);
    map.get(r.episodeId).push(r);
  }
  return map;
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const TZ = cfg.timezone;
  const LEDGER = cfg.paths.ledgerFile;
  const EMOTION_HISTORY = cfg.paths.emotionHistory;

  function localDate(iso) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    return localDateAt(ms, TZ);
  }
  function localTime(iso) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '';
    return localTimeAt(ms, TZ);
  }
  function describeEpisode(episodeId, recs) {
    const lines = [];
    const opened = recs.find(r => r.type === 'episode.opened');
    const feel = recs.filter(r => r.type === 'feeling.recorded');
    const expr = recs.filter(r => r.type === 'expression.sent');
    const resp = recs.filter(r => r.type === 'response.received');
    const firstAt = opened?.at ?? recs[0]?.at;
    lines.push(`── ${episodeId}  ${localDate(firstAt)} ${localTime(firstAt)}  [${opened?.kind ?? '?'}${opened?.trigger ? '·' + opened.trigger : ''}]`);
    if (opened?.inbound) lines.push(`   发生了什么：${opened.inbound.text || '（空）'}  〔消息 ${opened.inbound.messageId || '—'}〕`);
    for (const r of recs.filter(x => x.type === 'inbound.received')) lines.push(`   又一句${r.steered ? '（插话）' : ''}：${r.text || '（空）'}  〔消息 ${r.messageId || '—'}〕`);
    if (feel.length === 0) lines.push('   感受记录：还没记（自评）');
    for (const r of feel) {
      lines.push(`   感受记录：${r.compound ? r.compound + '：' : ''}${(r.feelings || []).map(f => `${f.name}${f.intensity}`).join('、')} —— ${r.why || ''}`);
      if (r.appraisal) lines.push(`     理解：${r.appraisal}`);
      if (Array.isArray(r.needs) && r.needs.length) lines.push(`     在意的需要：${r.needs.map(n => `${n.name}·${n.effect}${n.weight && n.weight !== '中' ? '/' + n.weight : ''}`).join('、')}`);
      if (r.agency) lines.push(`     谁造成：${r.agency}`);
      if (r.coping) lines.push(`     能不能应对：${r.coping}`);
      if (r.expectancy) lines.push(`     原来以为：${r.expectancy}`);
      if (Number.isFinite(r.certainty)) lines.push(`     确定度：${r.certainty}`);
      if (Array.isArray(r.regulationWays) && r.regulationWays.length) lines.push(`     缓过来的办法：${r.regulationWays.join('、')}${Number.isFinite(r.regulationEffect) ? '（' + r.regulationEffect + '）' : ''}`);
    }
    if (expr.length === 0) lines.push('   实际表达：还没有记录到外发');
    for (const r of expr) lines.push(`   表达/发出：${r.notice ? '【提示】' : ''}${r.preview || '（无文字）'}${r.images ? ' [图×' + r.images + ']' : ''}  〔消息 ${r.messageId || '—'}，${r.chars}字〕`);
    if (resp.length) for (const r of resp) lines.push(`   回应：${r.text || '（空）'}  〔消息 ${r.messageId || '—'}，距上一次表达 ${Math.round((r.lagMs || 0) / 1000)} 秒〕`);
    return lines.join('\n');
  }

  const [cmd, ...rest] = cfg.args;
  const records = readJsonl(LEDGER);
  if (cmd === 'recent') {
    const i = rest.indexOf('--n');
    const n = i >= 0 ? Math.max(1, Number(rest[i + 1]) || 5) : 5;
    const groups = [...groupByEpisode(records).entries()].slice(-n);
    if (groups.length === 0) { console.log('经历账还是空的。'); process.exit(0); }
    for (const [id, recs] of groups) { console.log(describeEpisode(id, recs)); console.log(''); }
  } else if (cmd === 'show') {
    const id = rest[0];
    const recs = groupByEpisode(records).get(id);
    if (!recs) { console.log('没找到经历：' + (id || '（没给编号）')); process.exitCode = 1; }
    else console.log(describeEpisode(id, recs));
  } else if (cmd === 'stats') {
    const groups = groupByEpisode(records);
    const counts = {};
    for (const r of records) counts[r.type] = (counts[r.type] || 0) + 1;
    console.log(`经历账：${records.length} 条记录，${groups.size} 段经历`);
    for (const [k, v] of Object.entries(counts)) console.log(`  ${k}：${v}`);
  } else if (cmd === 'audit') {
    const di = rest.indexOf('--date');
    const date = di >= 0 ? rest[di + 1] : localDate(new Date().toISOString());
    const groups = groupByEpisode(records);
    const eh = readJsonl(EMOTION_HISTORY);
    let n = 0, withExpr = 0, withFeel = 0, linkedEmotion = 0, withResp = 0;
    const problems = [];
    for (const [id, recs] of groups) {
      const firstAt = recs[0]?.at;
      if (localDate(firstAt) !== date) continue;
      n += 1;
      const hasExpr = recs.some(r => r.type === 'expression.sent');
      const hasFeel = recs.some(r => r.type === 'feeling.recorded');
      const hasResp = recs.some(r => r.type === 'response.received');
      const emoLinked = eh.filter(r => r.episodeId === id);
      if (hasExpr) withExpr += 1;
      if (hasFeel) withFeel += 1;
      if (hasResp) withResp += 1;
      if (emoLinked.length) linkedEmotion += 1;
      if (hasFeel) {
        const feelLedger = recs.filter(r => r.type === 'feeling.recorded').length;
        const feelHistory = emoLinked.filter(r => r.type === 'feel').length;
        if (feelLedger !== feelHistory) problems.push(`${id}：账本感受 ${feelLedger} 条 ≠ 情绪历史带本编号的 feel ${feelHistory} 条`);
      }
    }
    console.log(`经历账对账 ${date}：${n} 段经历；有表达记录 ${withExpr}，有感受记录 ${withFeel}，有回应记录 ${withResp}，情绪历史带编号对上 ${linkedEmotion}`);
    console.log(problems.length ? '对不上的地方：\n  ' + problems.join('\n  ') : '未发现「账本感受 vs 情绪历史」条数对不上。');
    console.log('（v0 只对账本与情绪历史的编号；消息与长期记忆的来源编号由后续步骤继续接。）');
  } else {
    usage();
    process.exitCode = 2;
  }
})().catch((error) => { console.error('ledger tool failed:', error?.message ?? error); process.exit(1); });
