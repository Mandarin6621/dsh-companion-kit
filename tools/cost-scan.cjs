#!/usr/bin/env node
'use strict';
/**
 * 会话用量与费用估算（只读 DSH 会话存档）。
 * 用法:
 *   node cost-scan.cjs [--json out.json] [--turns sidPrefix]
 *                       [--archive-dir <dir>] [--session-prefix <prefix>] [--timezone <IANA>]
 * 说明:
 *   - 只读取 <archiveDir>/<workspace>/<sessionId>/session*.zstd，不改写任何会话。
 *   - 价目表与峰谷时段是示例（记录于 2026-12 的 deepseek-flash 公开价），不是实时报价；
 *     请按自己实际使用的模型/价格核对并修改 PRICES / isPeak。
 *   - 不依赖插件层，只用 Node 内置模块。
 */
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./lib/config.cjs');
const { parts, localDate, localTime, addDays, zonedTimeToUtc } = require('./lib/time.cjs');

function usage() {
  console.log([
    '会话用量与费用估算（只读；不依赖插件层）',
    '用法：',
    '  node cost-scan.cjs [--json <out.json>] [--turns <sidPrefix>]',
    '                      [--archive-dir <会话存档目录>] [--session-prefix <会话id前缀>] [--timezone <IANA时区>]',
    '  node cost-scan.cjs --help',
    '配置：COMPANION_SESSION_ARCHIVE_DIR（默认 <dataDir>/dsh-sessions）、COMPANION_SESSION_PREFIX、COMPANION_TZ，或 tools/config.json / --config <file>。',
    '注意：PRICES / isPeak 是示例价目（2026-12 的 deepseek-flash 公开价），请按实际模型核对。',
  ].join('\n'));
}

function msToStamp(ms, timezone) {
  if (!Number.isFinite(ms)) return '?';
  return localDate(ms, timezone) + ' ' + localTime(ms, timezone);
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h')) { usage(); return; }

  const cfg = loadConfig();
  const args = cfg.args;
  const argOf = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return '';
    const v = args[i + 1];
    return typeof v === 'string' && !v.startsWith('--') ? v : '';
  };
  const timezone = argOf('--timezone') || cfg.timezone;
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date()); } catch { throw new Error('无效的时区设置：' + timezone); }
  const archiveDir = argOf('--archive-dir') ? path.resolve(process.cwd(), argOf('--archive-dir')) : cfg.paths.sessionArchiveDir;
  const sessionPrefix = args.includes('--session-prefix') ? argOf('--session-prefix') : cfg.sessionPrefix;

  const now = new Date();
  const today = localDate(now.getTime(), timezone);
  const [y, m, d] = today.split('-').map(Number);
  const dayStartMs = zonedTimeToUtc(y, m, d, 0, 0, 0, timezone);
  const [ny, nm, nd] = addDays(today, 1).split('-').map(Number);
  const dayEndMs = zonedTimeToUtc(ny, nm, nd, 0, 0, 0, timezone);

  // 示例价目（人民币 / 百万 tokens；2026-12 记录的 deepseek-flash 公开价，按时段区分峰谷）。
  // 不是实时价格，也不代表其他模型；请自行核对修改。
  const PRICES = {
    flash: { hit: { peak: 0.04, off: 0.02 }, miss: { peak: 2, off: 1 }, out: { peak: 8, off: 4 } },
  };
  function isPeak(ms) {
    const p = parts(ms, timezone);
    const wd = p.weekday; // Mon..Sun
    if (wd === 'Sat' || wd === 'Sun') return false;
    const h = Number(p.hour), min = Number(p.minute);
    const t = h * 60 + min;
    return (t >= 9 * 60 && t < 12 * 60) || (t >= 14 * 60 && t < 18 * 60);
  }
  function priceFor(ms) { return PRICES.flash; }
  function costOf(u, ms) {
    const p = priceFor(ms), peak = isPeak(ms), tag = peak ? 'peak' : 'off';
    return (u.inputTokens * p.miss[tag] + u.cacheReadTokens * p.hit[tag] + u.outputTokens * p.out[tag] + (u.cacheWriteTokens || 0) * p.miss[tag]) / 1e6;
  }
  function zero() { return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, apiCalls: 0, cost: 0 }; }
  function add(a, b) { for (const k of Object.keys(b)) a[k] = (a[k] || 0) + b[k]; return a; }
  function decodeSession(file) {
    const b = fs.readFileSync(file);
    const offs = [];
    for (let i = 0; i < b.length - 4; i++) if (b[i] === 0x28 && b[i + 1] === 0xb5 && b[i + 2] === 0x2f && b[i + 3] === 0xfd) offs.push(i);
    let out = '';
    for (let k = 0; k < offs.length; k++) {
      const end = k + 1 < offs.length ? offs[k + 1] : b.length;
      try { out += zlib.zstdDecompressSync(b.subarray(offs[k], end)).toString('utf8'); } catch (e) { /* skip bad frame */ }
    }
    return out.split('\n').filter(Boolean);
  }
  function workspaceLabel(s) {
    const cwd = s.header && typeof s.header.cwd === 'string' ? s.header.cwd : '';
    if (cwd) { const norm = cwd.replace(/[\\/]+$/, ''); return path.basename(norm) || norm; }
    return String(s.ws || 'session').replace(/^-+|-+$/g, '') || 'session';
  }

  if (!fs.existsSync(archiveDir)) throw new Error('会话存档目录不存在：' + archiveDir + '（可用 --archive-dir 或 COMPANION_SESSION_ARCHIVE_DIR 配置）');
  const sessions = [];
  for (const ws of fs.readdirSync(archiveDir)) {
    const wsDir = path.join(archiveDir, ws);
    let wsStat; try { wsStat = fs.statSync(wsDir); } catch { continue; }
    if (!wsStat.isDirectory()) continue;
    for (const sid of fs.readdirSync(wsDir)) {
      const sidDir = path.join(wsDir, sid);
      try { if (!fs.statSync(sidDir).isDirectory()) continue; } catch { continue; }
      const files = fs.readdirSync(sidDir).filter(f => /^session.*\.zstd$/i.test(f));
      if (!files.length) continue;
      const f = path.join(sidDir, files.includes('session.v4.jsonl.zstd') ? 'session.v4.jsonl.zstd' : files[0]);
      const st = fs.statSync(f);
      if (st.mtimeMs < dayStartMs) continue;
      const lines = decodeSession(f);
      const sess = { ws, sid, header: null, turns: new Map(), total: zero(), events: [] };
      for (const l of lines) {
        let o; try { o = JSON.parse(l); } catch { continue; }
        if (o.type === 'session') { sess.header = o; continue; }
        if (o.type === 'assistant/message' && o.data && o.data.usage && typeof o.time === 'number' && o.time >= dayStartMs && o.time < dayEndMs) {
          const u = o.data.usage;
          const c = { inputTokens: u.inputTokens || 0, outputTokens: u.outputTokens || 0, cacheReadTokens: u.cacheReadTokens || 0, cacheWriteTokens: u.cacheWriteTokens || 0, totalTokens: u.totalTokens || 0, apiCalls: 1 };
          add(sess.total, c);
          const cost = costOf(c, o.time); sess.total.cost += cost;
          const turn = o.data.turn ?? -1;
          let tr = sess.turns.get(turn);
          if (!tr) { tr = { turn, firstMs: o.time, lastMs: o.time, usage: zero(), tools: {} }; sess.turns.set(turn, tr); }
          tr.firstMs = Math.min(tr.firstMs, o.time); tr.lastMs = Math.max(tr.lastMs, o.time); add(tr.usage, c); tr.usage.cost += cost;
          for (const cc of (o.data.message && o.data.message.content) || []) if (cc.type === 'tool-call') { const n = cc.name || cc.toolName || '?'; tr.tools[n] = (tr.tools[n] || 0) + 1; }
        }
      }
      if (sess.total.apiCalls > 0 || (sessionPrefix && String(sid).startsWith(sessionPrefix))) { sess.turns = [...sess.turns.values()].sort((a, b) => a.firstMs - b.firstMs); sessions.push(sess); }
    }
  }
  sessions.sort((a, b) => (Number(a.header?.createdAt) || 0) - (Number(b.header?.createdAt) || 0));
  for (const s of sessions) {
    const t = s.total;
    console.log(`${workspaceLabel(s)} | ${s.sid} | turns ${s.turns.length} calls ${t.apiCalls} | in ${t.inputTokens} out ${t.outputTokens} hit ${t.cacheReadTokens} total ${t.totalTokens} | ¥${t.cost.toFixed(2)} | ${msToStamp(s.turns[0]?.firstMs, timezone)} → ${localTime(s.turns[s.turns.length - 1]?.lastMs, timezone)}`);
  }
  const idx = args.indexOf('--json');
  if (idx >= 0) {
    const out = args[idx + 1];
    if (!out || out.startsWith('--')) throw new Error('--json 需要一个输出文件路径');
    fs.writeFileSync(out, JSON.stringify(sessions, null, 1));
  }
  const ti = args.indexOf('--turns');
  if (ti >= 0) {
    const pref = args[ti + 1] || '';
    for (const s of sessions) {
      if (!s.sid.includes(pref)) continue;
      console.log('\n=== ' + s.sid);
      for (const tr of s.turns) {
        const u = tr.usage;
        const tools = Object.entries(tr.tools).map(([k, v]) => `${k}×${v}`).join(' ');
        console.log(`T${tr.turn} ${localTime(tr.firstMs, timezone)}-${localTime(tr.lastMs, timezone)} | ¥${u.cost.toFixed(3)} | tok ${u.totalTokens} (in ${u.inputTokens}/hit ${u.cacheReadTokens}/out ${u.outputTokens}) | ${tools}`);
      }
    }
  }
})().catch((error) => { console.error('cost-scan failed:', error?.message ?? error); process.exit(1); });
