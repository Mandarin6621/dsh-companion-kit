#!/usr/bin/env node
'use strict';
/*
 * 每日自检（selfcheck）— 汇总各模块健康数据，打印今日数据摘要，并写一份数据快照到 <selfcheckDir>/_data/。
 * 用法：
 *   node selfcheck.cjs                  # 打印今日数据摘要（中文），并写一份数据快照
 *   node selfcheck.cjs --json           # 打印采集到的原始 JSON（同样会写快照）
 *   node selfcheck.cjs suggestion-get   # 看今天日志里「今日建议」那段和是否已汇报
 *   node selfcheck.cjs suggestion-mark  # 标记今天这条建议已汇报
 *   node selfcheck.cjs --help
 * 它只捞数据、不替使用者做判断；哪儿正常、哪儿拖后腿、今天给哪条建议，由看摘要的人来定。
 * 本脚本只读各模块数据文件，不依赖插件层运行；用量一节会尝试调用同目录的 cost-scan.cjs。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadConfig } = require('./lib/config.cjs');
const { localDate: dateAt, localDateTime: dateTimeAt } = require('./lib/time.cjs');

function usage() {
  console.log([
    '每日自检（selfcheck）数据摘要工具',
    '用法：',
    '  node selfcheck.cjs                  # 打印今日数据摘要，并写入 <selfcheckDir>/_data/<date>.json',
    '  node selfcheck.cjs --json           # 打印原始 JSON',
    '  node selfcheck.cjs suggestion-get   # 读取当天日志中的「今日建议」与已汇报标记',
    '  node selfcheck.cjs suggestion-mark  # 标记当天建议已汇报',
    '  node selfcheck.cjs --help',
    '配置：COMPANION_DATA_DIR 及 COMPANION_* 路径变量（见 tools/README.md），或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const TZ = cfg.timezone;
  const WORK = cfg.dataDir;
  const SELF = cfg.paths.selfcheckDir;
  const DATA = path.join(SELF, '_data');
  const STATE = path.join(SELF, '_state.json');
  const DIARY = cfg.paths.diaryDir;
  const VAULT = cfg.paths.memoryVaultDir;
  const LOGS = cfg.paths.logsDir;
  const args = cfg.args;
  const flags = args.filter(a => a.startsWith('-'));
  const cmd = (args.find(a => !a.startsWith('-')) || 'report').toLowerCase();

  function toMs(d) {
    if (d instanceof Date) return d.getTime();
    if (typeof d === 'number') return d;
    if (d === undefined || d === null) return Date.now();
    const ms = Date.parse(String(d));
    return Number.isFinite(ms) ? ms : Date.now();
  }
  function localDate(d) { return dateAt(toMs(d), TZ); }
  function localTime(d) { return dateTimeAt(toMs(d), TZ); }
  function safe(fn) { try { return fn(); } catch { return null; } }
  function lines(file) { return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean); }
  function jsonl(file) { return lines(file).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); }
  function kb(n) { return n == null ? '?' : (n < 1024 ? n + 'B' : n < 1048576 ? (n / 1024).toFixed(1) + 'KB' : (n / 1048576).toFixed(2) + 'MB'); }
  function info(file) { return safe(() => { const s = fs.statSync(file); return { exists: true, size: s.size, mtime: localTime(s.mtime), mtimeMs: s.mtimeMs }; }) || { exists: false }; }
  function timeOf(x) { const t = x.at || x.localTime || ''; if (!t) return ''; const d = new Date(t); return isNaN(d) ? String(t) : localTime(d); }
  function countBy(arr, key) { const o = {}; for (const x of arr) { const k = typeof key === 'function' ? key(x) : x[key]; o[k] = (o[k] || 0) + 1; } return o; }

  function collectUsage() {
    const script = cfg.costScanScript;
    if (!fs.existsSync(script)) return { error: '找不到用量统计脚本: ' + script };
    fs.mkdirSync(DATA, { recursive: true });
    const tmp = path.join(DATA, '_usage_tmp_' + process.pid + '.json');
    try {
      const scanArgs = [script, '--json', tmp, '--archive-dir', cfg.paths.sessionArchiveDir, '--timezone', TZ];
      if (cfg.sessionPrefix) scanArgs.push('--session-prefix', cfg.sessionPrefix);
      const r = spawnSync(process.execPath, scanArgs, { encoding: 'utf8', timeout: 60000 });
      if (r.error) return { error: String(r.error.message || r.error).slice(-300) };
      if (r.status !== 0) return { error: (String(r.stderr || '') + String(r.stdout || '') || 'cost-scan failed').slice(-300) };
      let raw;
      try { raw = JSON.parse(fs.readFileSync(tmp, 'utf8')); } catch (e) { return { error: '读取 cost-scan 输出失败: ' + e.message }; }
      const scoped = cfg.sessionPrefix ? raw.filter(s => String(s.sid || '').startsWith(cfg.sessionPrefix)) : raw;
      const sum = { turns: 0, apiCalls: 0, tokens: 0, input: 0, output: 0, hit: 0, cost: 0, durs: [] };
      const bySession = [];
      for (const s of scoped) {
        const t = s.total || {};
        const turns = s.turns || [];
        for (const tr of turns) {
          if (tr.firstMs && tr.lastMs && tr.lastMs >= tr.firstMs) sum.durs.push(tr.lastMs - tr.firstMs);
        }
        sum.turns += turns.length; sum.apiCalls += t.apiCalls || 0; sum.tokens += t.totalTokens || 0; sum.input += t.inputTokens || 0; sum.output += t.outputTokens || 0; sum.hit += t.cacheReadTokens || 0; sum.cost += t.cost || 0;
        bySession.push({ sid: String(s.sid || '').slice(-8), turns: turns.length, tokens: t.totalTokens || 0, cost: +(t.cost || 0).toFixed(2) });
      }
      bySession.sort((a, b) => b.tokens - a.tokens);
      const durs = sum.durs; delete sum.durs;
      return { ...sum, cost: +sum.cost.toFixed(2), avgTurnSeconds: durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length / 1000) : null, maxTurnSeconds: durs.length ? Math.max(...durs) / 1000 : null, bySession };
    } catch (e) {
      return { error: String(e && e.message ? e.message : e).slice(-300) };
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  }

  function collect() {
    const now = new Date(); const today = localDate(now);
    const out = { generatedAt: localTime(now), date: today };

    // —— 经历账（ledger）
    out.ledger = safe(() => {
      const rows = jsonl(cfg.paths.ledgerFile);
      const t = rows.filter(r => String(r.localTime || '').startsWith(today));
      return { total: rows.length, today: t.length, lastAt: rows.length ? (rows[rows.length - 1].localTime || '') : '', types: countBy(rows, r => r.type || '?'), todayTypes: countBy(t, r => r.type || '?') };
    });

    // —— 记忆箱（memory box）
    out.memoryBox = safe(() => {
      const file = path.join(WORK, 'memory-box', 'box.jsonl');
      const rows = jsonl(file);
      const t = rows.filter(r => String(r.localTime || '').startsWith(today));
      return { total: rows.length, today: t.length, lastAt: rows.length ? (rows[rows.length - 1].localTime || '') : '', types: countBy(rows, r => r.type || '?') };
    });

    // —— 情绪（emotion）
    out.emotion = safe(() => {
      const rows = jsonl(cfg.paths.emotionHistory);
      const t = rows.filter(r => localDate(new Date(r.at)) === today);
      return { historyTotal: rows.length, historyToday: t.length, lastAt: rows.length ? timeOf(rows[rows.length - 1]) : '', state: info(cfg.paths.emotionState) };
    });

    // —— 用语本（phrasing）
    out.language = safe(() => {
      const j = JSON.parse(fs.readFileSync(path.join(cfg.paths.phrasingDir, 'state.json'), 'utf8'));
      return { items: (j.items || []).length, feedback: (j.feedbackLog || []).length, updatedAt: j.updatedAt ? localTime(new Date(j.updatedAt)) : '' };
    });

    // —— 状态节律（body）：四变量状态 + 今日变动
    out.body = safe(() => {
      const s = JSON.parse(fs.readFileSync(path.join(cfg.paths.bodyDir, 'state.json'), 'utf8'));
      const rows = jsonl(path.join(cfg.paths.bodyDir, 'history.jsonl'));
      const t = rows.filter(r => localDate(new Date(r.at)) === today);
      return { energy: s.energy, sleepiness: s.sleepiness, social: s.social, curiosity: s.curiosity, updatedAt: s.updatedAt ? localTime(new Date(s.updatedAt)) : '', historyTotal: rows.length, historyToday: t.length, todayEvents: countBy(t, r => r.event || '?') };
    });

    // —— 心跳（heartbeat）回合记录
    // 一次心跳在 history.jsonl 里会拆成多行：1 条 taskType=heartbeat 的行，加上同一时刻、同一会话里
    // 若干条 taskType=scheduled 的行（它们其实是这一轮里的各步，不是多次定时）。
    // 所以按「触发时刻」归组：heartbeat 行起头，±2 秒内同会话的 scheduled 行并进来，
    // 并组后只要有 messageIds 就算这一轮开口了；没并进任何心跳的 scheduled 行是普通回合/其他定时，单列。
    out.heartbeat = safe(() => {
      const rows = jsonl(cfg.paths.heartbeatFile);
      const t = rows.filter(r => r.localDate === today).sort((a, b) => (a.atMs || 0) - (b.atMs || 0));
      const ms = r => Number.isFinite(Number(r.atMs)) ? Number(r.atMs) : Date.parse(r.at || '');
      const TOLERANCE_MS = 2000;
      const used = new Set();
      const rounds = [];
      for (const hb of t) {
        if (hb.taskType !== 'heartbeat') continue;
        used.add(hb);
        const group = [hb];
        for (const r of t) {
          if (r.taskType === 'heartbeat' || used.has(r) || r.sessionId !== hb.sessionId) continue;
          if (Math.abs(ms(r) - ms(hb)) <= TOLERANCE_MS) { group.push(r); used.add(r); }
        }
        const startMs = ms(hb);
        let endMs = startMs;
        for (const r of group) {
          for (const k of ['endedAt', 'recordedAt']) { const v = Date.parse(r[k] || ''); if (Number.isFinite(v) && v > endMs) endMs = v; }
        }
        const messages = group.flatMap(r => Array.isArray(r.messageIds) ? r.messageIds : []).filter(Boolean);
        rounds.push({ at: hb.localTime || '', spoke: messages.length > 0, messages: messages.length, seconds: Math.max(0, endMs - startMs) / 1000 });
      }
      const others = t.filter(r => !used.has(r));
      const durs = rounds.map(r => r.seconds).filter(x => x >= 0);
      return {
        heartbeats: rounds.length,
        spoke: rounds.filter(r => r.spoke).length,
        messagesSent: rounds.reduce((n, r) => n + r.messages, 0),
        avgSeconds: durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : null,
        rounds,
        other: { total: others.length, sent: others.filter(r => r.result === 'sent').length, byType: countBy(others, r => r.taskType || '?') },
      };
    });

    // —— 预判（lookout）/ 表达关（expression gate）的账：从经历账里数
    if (out.ledger) {
      const tt = out.ledger.todayTypes || {};
      out.lookout = { predictedTotal: out.ledger.types['lookout.predicted'] || 0, reviewedTotal: out.ledger.types['lookout.reviewed'] || 0, predictedToday: tt['lookout.predicted'] || 0, reviewedToday: tt['lookout.reviewed'] || 0 };
      out.gate = { decidedTotal: out.ledger.types['gate.decided'] || 0, reviewedTotal: out.ledger.types['gate.reviewed'] || 0 };
    }

    // —— 日记（journal）
    out.diary = safe(() => {
      const files = fs.readdirSync(DIARY).filter(f => /^\d{4}-\d{2}-\d{2}\.(?:txt|md)$/.test(f)).sort();
      const latest = files[files.length - 1] || null;
      return { count: files.length, latest, latestMtime: latest ? info(path.join(DIARY, latest)).mtime : null };
    });

    // —— 长期记忆库
    out.vault = {};
    for (const name of ['INDEX.md', 'auto-memory.md', 'memory.jsonl', 'self.md', 'preferences.md', 'projects.md']) {
      out.vault[name] = info(path.join(VAULT, name));
    }

    // —— 桥接日志
    out.bridge = {};
    for (const name of cfg.bridgeLogs.files) out.bridge[name] = info(path.join(LOGS, name));
    out.bridgeErrTail = [];
    if (cfg.bridgeLogs.errorFile) {
      out.bridgeErrTail = safe(() => {
        const r = lines(path.join(LOGS, cfg.bridgeLogs.errorFile)).slice(-20);
        return r.filter(l => /error|fail|exception|crash|EADDR|unhandled/i.test(l) && !/model listing/i.test(l)).slice(-3);
      }) || [];
    }

    // —— 每日自检自己的日志
    out.selfcheck = safe(() => ({ logs: fs.readdirSync(SELF).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort() })) || { logs: [] };

    // —— 今日用量（cost-scan）
    out.usage = safe(() => collectUsage());

    return out;
  }

  function render(o) {
    const L = [];
    L.push(`【每日自检数据摘要】${o.generatedAt}（${o.date}）`);
    L.push('■ 通道');
    if (o.bridge) {
      const e = o.bridge[cfg.bridgeLogs.errorFile] || {}, a = o.bridge[cfg.bridgeLogs.activityFile] || {};
      L.push(`  桥接日志最后写入: ${a.mtime || '?'}；错误日志: ${e.exists ? (e.size === 0 ? '空（0字节）' : kb(e.size)) : '缺失'}`);
    }
    if (o.bridgeErrTail && o.bridgeErrTail.length) L.push(`  错误日志尾部可疑行: ${o.bridgeErrTail.length} 行`);
    L.push('■ 模块');
    if (o.ledger) L.push(`  经历账(ledger): 共 ${o.ledger.total} 条，今日 ${o.ledger.today} 条，最后 ${o.ledger.lastAt || '?'}；今日类型 ${JSON.stringify(o.ledger.todayTypes)}`);
    if (o.memoryBox) L.push(`  记忆箱(memory box): 共 ${o.memoryBox.total} 条，今日 ${o.memoryBox.today} 条，最后 ${o.memoryBox.lastAt || '?'}`);
    if (o.emotion) L.push(`  情绪(emotion): 历史 ${o.emotion.historyTotal} 条，今日 ${o.emotion.historyToday} 条，最后 ${o.emotion.lastAt || '?'}；state ${o.emotion.state.exists ? '在，' + o.emotion.state.mtime : '缺失'}`);
    if (o.language) L.push(`  用语本(phrasing): 条目 ${o.language.items}，回响 ${o.language.feedback}，最后更新 ${o.language.updatedAt || '?'}`);
    if (o.body) L.push(`  状态节律(body·模拟值): 精力 ${o.body.energy} / 困倦 ${o.body.sleepiness} / 想说话 ${o.body.social} / 兴致 ${o.body.curiosity}；今日变动 ${o.body.historyToday} 条（${JSON.stringify(o.body.todayEvents)}），最后 ${o.body.updatedAt || '?'}`);
    if (o.heartbeat) {
      const hb = o.heartbeat, spokeAt = hb.rounds.filter(r => r.spoke).map(r => r.at).join('、') || '无';
      L.push(`  心跳(heartbeat): 今日心跳 ${hb.heartbeats} 次（${hb.rounds.map(r => r.at).join('、') || '无'}），其中开口 ${hb.spoke} 次（${spokeAt}，共发出 ${hb.messagesSent} 条），平均耗时 ${hb.avgSeconds == null ? '?' : hb.avgSeconds + '秒'}`);
      L.push(`    其他回合/定时记录 ${hb.other.total} 条（发出 ${hb.other.sent}），不计入心跳`);
    }
    if (o.lookout) L.push(`  预判(lookout): 累计预测 ${o.lookout.predictedTotal} / 对账 ${o.lookout.reviewedTotal}；今日预测 ${o.lookout.predictedToday} / 对账 ${o.lookout.reviewedToday}`);
    if (o.gate) L.push(`  表达关(expression gate): 判断小账累计 ${o.gate.decidedTotal} 条，对账 ${o.gate.reviewedTotal} 条`);
    if (o.diary) L.push(`  日记(journal): 共 ${o.diary.count} 篇，最新 ${o.diary.latest || '无'}（${o.diary.latestMtime || ''}）`);
    if (o.vault) {
      const mem = (k) => { const v = o.vault[k]; return v ? `${kb(v.size)}（${v.mtime || '更新时间未知'}）` : '缺失'; };
      L.push(`  长期记忆: auto-memory ${mem('auto-memory.md')}，INDEX ${mem('INDEX.md')}，preferences ${mem('preferences.md')}，self ${mem('self.md')}`);
    }
    if (o.selfcheck) L.push(`  每日自检日志: 已有 ${o.selfcheck.logs.length} 天（最新 ${o.selfcheck.logs[o.selfcheck.logs.length - 1] || '无'}）`);
    L.push('■ 开销与速度（今日会话，cost-scan 估算）');
    if (o.usage && !o.usage.error) {
      L.push(`  今日回合 ${o.usage.turns} 个，tokens ${(o.usage.tokens / 10000).toFixed(1)}万（命中 ${(o.usage.hit / 10000).toFixed(1)}万 / 输出 ${(o.usage.output / 10000).toFixed(1)}万），估算 ¥${o.usage.cost}`);
      L.push(`  回合耗时: 平均 ${o.usage.avgTurnSeconds == null ? '?' : o.usage.avgTurnSeconds + '秒'}，最慢 ${o.usage.maxTurnSeconds == null ? '?' : Math.round(o.usage.maxTurnSeconds) + '秒'}；按会话最重: ${((o.usage.bySession || [])[0] || {}).sid || '?'}`);
      L.push(`  分会话: ${(o.usage.bySession || []).map(s => `${s.sid} ${s.turns}回合 ${(s.tokens / 10000).toFixed(1)}万 ¥${s.cost}`).join(' | ')}`);
    } else if (o.usage && o.usage.error) L.push(`  用量统计失败: ${o.usage.error}`);
    else L.push('  用量统计缺失');
    L.push('（以上只是脚本捞的原始数；异常或拖后腿要结合日志和定时任务名单自行判断。）');
    return L.join('\n');
  }

  function readState() { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } }
  function writeState(s) { fs.mkdirSync(SELF, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(s, null, 2), 'utf8'); }
  function extractSuggestion(text) {
    const arr = text.split(/\r?\n/); let start = -1; const out = [];
    for (const line of arr) {
      if (/^##\s*今日建议/.test(line)) { start = 0; continue; }
      if (start >= 0 && /^##\s/.test(line)) break;
      if (start >= 0) out.push(line);
    }
    return out.join('\n').trim();
  }

  if (cmd === 'suggestion-get') {
    const today = localDate(new Date()); const file = path.join(SELF, today + '.md');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const state = readState();
    console.log(JSON.stringify({ date: today, logExists: fs.existsSync(file), suggestion: extractSuggestion(text), reported: !!(state[today] && state[today].reported) }, null, 2));
  } else if (cmd === 'suggestion-mark') {
    const today = localDate(new Date()); const state = readState(); state[today] = { ...(state[today] || {}), reported: true, reportedAt: localTime(new Date()) };
    writeState(state); console.log('已标记 ' + today + ' 的建议为已汇报');
  } else {
    const out = collect();
    if (flags.includes('--json')) console.log(JSON.stringify(out, null, 2));
    else console.log(render(out));
    safe(() => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(path.join(DATA, out.date + '.json'), JSON.stringify(out, null, 2), 'utf8'); });
  }
})().catch((error) => { console.error('selfcheck failed:', error?.message ?? error); process.exit(1); });
