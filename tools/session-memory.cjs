#!/usr/bin/env node
'use strict';

// 旧会话记忆：只读解压 DSH 的会话存档，抽取“用户说的话 + 助手最终回复的文字”，
// 建成可检索的本地小索引。不读/不索引 reasoning、工具调用、系统提示、运行时快照；全部只在本机。
// 本脚本只依赖 Node 内置模块，不依赖插件层。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { loadConfig } = require('./lib/config.cjs');
const { localDate, localDateTime, zonedTimeToUtc } = require('./lib/time.cjs');

let ARCHIVE_DIR = '';
let DATA_DIR = '';
let SESSIONS_FILE = '';
let MESSAGES_FILE = '';
let STATS_FILE = '';
let TZ = 'Asia/Shanghai';

function clean(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}
function decodeFrames(buf) {
  const idx = [];
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) idx.push(i);
  }
  idx.push(buf.length);
  const parts = [];
  let failed = 0;
  let pos = 0;
  while (pos < idx.length - 1) {
    let done = false;
    for (let end = pos + 1; end < idx.length; end++) {
      try {
        parts.push(zlib.zstdDecompressSync(buf.subarray(idx[pos], idx[end])));
        pos = end; done = true; break;
      } catch { /* maybe a fake magic inside a frame; extend to next boundary */ }
    }
    if (!done) { failed++; pos++; }
  }
  return { text: Buffer.concat(parts).toString('utf8'), failed };
}
function textOf(content, allowedTypes) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(c => c && allowedTypes.includes(c.type) && typeof c.text === 'string').map(c => c.text).join('\n');
}
function parseSessionFile(file) {
  let raw;
  try { raw = fs.readFileSync(file); } catch { return null; }
  const decoded = decodeFrames(raw);
  const recs = [];
  for (const line of decoded.text.split(/\r?\n/)) {
    if (!line) continue;
    try { const r = JSON.parse(line); if (r && r.type) recs.push(r); } catch { /* skip torn line */ }
  }
  const header = recs.find(r => r.type === 'session');
  if (!header) return null;
  const messages = [];
  let title = '';
  let firstTime = null, lastTime = null;
  for (const r of recs) {
    if (r.type === 'session/title' && r.data && typeof r.data.title === 'string') { title = r.data.title; continue; }
    const t = typeof r.time === 'number' ? r.time : null;
    if (r.type === 'user/message') {
      const d = r.data || {};
      const src = d.source || {};
      if (src.form === 'snapshot' || (src.kind && src.kind === 'plugin' && src.plugin === '@deepseek-ai/dsh-system-prompt')) continue;
      let text = textOf(d.content, ['text', 'input-text']).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
      if (!text) continue;
      if (/^Current runtime context\./.test(text) || /^Current DSH file policy:/.test(text)) continue;
      messages.push({ role: 'user', ts: t, text: clean(text, 4000) });
      if (t) { firstTime = firstTime === null ? t : Math.min(firstTime, t); lastTime = lastTime === null ? t : Math.max(lastTime, t); }
    } else if (r.type === 'assistant/message') {
      const m = (r.data && r.data.message) || {};
      const text = textOf(m.content, ['text']).trim();
      if (!text) continue;
      messages.push({ role: 'assistant', ts: t, text: clean(text, 4000) });
      if (t) { firstTime = firstTime === null ? t : Math.min(firstTime, t); lastTime = lastTime === null ? t : Math.max(lastTime, t); }
    }
  }
  if (!messages.length) return null;
  const id = path.basename(path.dirname(file));
  const relative = path.relative(ARCHIVE_DIR, file);
  const workspace = path.basename(path.dirname(path.dirname(file)));
  const session = {
    id, title: clean(title || messages.find(m => m.role === 'user').text.replace(/\s+/g, ' '), 80),
    createdAt: header.createdAt || (firstTime ? new Date(firstTime).toISOString() : null),
    firstMessageAt: firstTime ? new Date(firstTime).toISOString() : null,
    lastMessageAt: lastTime ? new Date(lastTime).toISOString() : null,
    messageCount: messages.length, userCount: messages.filter(m => m.role === 'user').length,
    assistantCount: messages.filter(m => m.role === 'assistant').length,
    cwd: header.cwd || null, workspace, relative: relative.replaceAll('\\', '/'), failedFrames: decoded.failed,
  };
  return { session, messages };
}
function cmdBuild() {
  if (!fs.existsSync(ARCHIVE_DIR)) throw new Error('会话存档目录不存在: ' + ARCHIVE_DIR);
  if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('当前 Node 不支持 zstd（需要较新的 Node 22+）');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const files = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/^session.*\.zstd$/i.test(ent.name)) files.push(p);
    }
  })(ARCHIVE_DIR);
  const sessions = [];
  let msgLines = 0; let failedFrames = 0; let skipped = 0;
  const tmpMsgs = MESSAGES_FILE + '.tmp';
  const fd = fs.openSync(tmpMsgs, 'w');
  try {
    for (const file of files) {
      let parsed = null;
      try { parsed = parseSessionFile(file); } catch { parsed = null; }
      if (!parsed) { skipped++; continue; }
      const { session, messages } = parsed;
      sessions.push(session);
      failedFrames += session.failedFrames || 0;
      let idx = 0;
      for (const m of messages) {
        const ts = m.ts ? new Date(m.ts).toISOString() : null;
        const line = JSON.stringify({ s: session.id, p: session.title, w: session.workspace, t: ts, r: m.role, i: idx++, x: m.text });
        fs.writeSync(fd, line + '\n');
        msgLines++;
      }
    }
  } finally { fs.closeSync(fd); }
  sessions.sort((a, b) => String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || '')));
  fs.renameSync(tmpMsgs, MESSAGES_FILE);
  fs.writeFileSync(SESSIONS_FILE, JSON.stringify({ version: 1, builtAt: new Date().toISOString(), count: sessions.length, sessions }, null, 2) + '\n', 'utf8');
  const stats = { ok: true, builtAt: new Date().toISOString(), archiveFiles: files.length, sessionsIndexed: sessions.length, skippedEmptyOrUnreadable: skipped, messages: msgLines, failedFrames, dataMB: Math.round(fs.statSync(MESSAGES_FILE).size / 104857.6) / 10 };
  fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2) + '\n', 'utf8');
  return stats;
}
function loadSessions() { try { return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')).sessions || []; } catch { return []; } }
function loadMessages() {
  let raw;
  try { raw = fs.readFileSync(MESSAGES_FILE, 'utf8'); } catch { throw new Error('还没有建索引，先运行 session-memory.cjs build'); }
  const out = [];
  for (const line of raw.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* skip */ } }
  return out;
}
function fmtTs(iso) {
  if (!iso) return '未知时间';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  // 统一按配置的时区展示（默认 Asia/Shanghai）。
  return localDateTime(d.getTime(), TZ);
}
function makeSnippet(text, terms, radius) {
  const lower = text.toLowerCase();
  let pos = -1;
  for (const t of terms) { const p = lower.indexOf(t); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
  if (pos < 0) return text.slice(0, Math.min(text.length, radius * 2 + 40)).replace(/\s+/g, ' ');
  const start = Math.max(0, pos - radius); const end = Math.min(text.length, pos + radius * 2);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
}
function dateBoundary(dateStr, endOfDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return NaN;
  return zonedTimeToUtc(Number(m[1]), Number(m[2]), Number(m[3]), endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, TZ);
}
function cmdSearch(args) {
  const q = clean(args.query || args.q, 200).toLowerCase();
  const terms = q.split(/[\s,，;；/|]+/).filter(Boolean);
  if (!terms.length) throw new Error('search 需要 --query <关键词>');
  const role = args.role || ''; const limit = Math.max(1, Math.min(50, Number(args.limit) || 8));
  const before = args.before ? dateBoundary(args.before, true) : null;
  const after = args.after ? dateBoundary(args.after, false) : null;
  const radius = Math.max(30, Math.min(300, Number(args.context) || 70));
  const rows = [];
  for (const m of loadMessages()) {
    if (role && m.r !== role) continue;
    const ts = m.t ? Date.parse(m.t) : 0;
    if (Number.isFinite(before) && before && ts > before) continue;
    if (Number.isFinite(after) && after && ts < after) continue;
    const lower = m.x.toLowerCase();
    let hits = 0; let all = true;
    for (const t of terms) { let c = 0, from = 0; while (true) { const p = lower.indexOf(t, from); if (p < 0) break; c++; from = p + t.length; } if (!c) all = false; hits += c; }
    if (!hits || (args.any !== true && !all)) continue;
    rows.push({ m, hits });
  }
  rows.sort((a, b) => b.hits - a.hits || String(b.m.t).localeCompare(String(a.m.t)));
  return { ok: true, query: q, matchedMessages: rows.length, returned: Math.min(limit, rows.length), results: rows.slice(0, limit).map(r => ({ session: r.m.s, title: r.m.p, role: r.m.r, at: fmtTs(r.m.t), ts: r.m.t, hits: r.hits, snippet: makeSnippet(r.m.x, terms, radius) })) };
}
function cmdRecent(args) {
  const role = args.role || ''; const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
  const rows = loadMessages().filter(m => (!role || m.r === role) && m.t).sort((a, b) => String(b.t).localeCompare(String(a.t))).slice(0, limit);
  return { ok: true, results: rows.map(m => ({ session: m.s, title: m.p, role: m.r, at: fmtTs(m.t), ts: m.t, text: m.x })) };
}
function cmdShow(args) {
  let sess = null;
  const key = clean(args.session || args.id || args.title, 120).toLowerCase();
  if (!key) throw new Error('show 需要 --session <会话id或id片段> 或 --title <标题关键词>');
  const sessions = loadSessions();
  if (args.title) sess = sessions.find(s => String(s.title).toLowerCase().includes(key));
  if (!sess) sess = sessions.find(s => s.id.toLowerCase() === key) || sessions.find(s => s.id.toLowerCase().includes(key));
  if (!sess) throw new Error('没找到会话: ' + key);
  const role = args.role || ''; const limit = Math.max(1, Math.min(200, Number(args.limit) || 40));
  const msgs = loadMessages().filter(m => m.s === sess.id && (!role || m.r === role)).slice(0, limit);
  return { ok: true, session: sess, returned: msgs.length, messages: msgs.map(m => ({ at: fmtTs(m.t), role: m.r, text: m.x })) };
}
function cmdList(args) {
  const q = clean(args.query, 80).toLowerCase(); const limit = Math.max(1, Math.min(200, Number(args.limit) || 20));
  let rows = loadSessions();
  if (q) rows = rows.filter(s => String(s.title).toLowerCase().includes(q) || String(s.cwd).toLowerCase().includes(q));
  return { ok: true, totalSessions: loadSessions().length, returned: Math.min(limit, rows.length), sessions: rows.slice(0, limit).map(s => ({ id: s.id, title: s.title, last: fmtTs(s.lastMessageAt || s.createdAt), messages: s.messageCount, workspace: s.workspace, cwd: s.cwd })) };
}
function selftest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-memory-test-'));
  try {
    const arc = path.join(tmp, 'archive', '--test--', 'session-t1'); fs.mkdirSync(arc, { recursive: true });
    const lines = [
      { type: 'session', version: 3, id: 't1', createdAt: '2026-09-18T07:00:00.000Z', cwd: '/tmp/example' },
      { type: 'user/message', seq: 1, time: 1789807001570, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好呀，第一次用 DSH' }] } },
      { type: 'user/message', seq: 2, time: 1789807001571, data: { role: 'user', source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' }, content: [{ type: 'text', text: 'Current runtime context. hidden' }] } },
      { type: 'assistant/message', seq: 3, time: 1789807005807, data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'secret reasoning' }, { type: 'text', text: '在的，这是第一次对话。' }] } } },
    ];
    const frames = lines.map(l => zlib.zstdCompressSync(Buffer.from(JSON.stringify(l) + '\n', 'utf8')));
    fs.writeFileSync(path.join(arc, 'session.v3.jsonl.zstd'), Buffer.concat(frames));
    const data = path.join(tmp, 'data');
    const r = spawnSync(process.execPath, [__filename, 'build'], { env: { ...process.env, COMPANION_SESSION_ARCHIVE_DIR: path.join(tmp, 'archive'), COMPANION_SESSION_MEMORY_DIR: data }, encoding: 'utf8' });
    if (r.status !== 0) throw new Error('build failed ' + r.stderr);
    const b = JSON.parse(r.stdout); if (b.sessionsIndexed !== 1 || b.messages !== 2) throw new Error('build counts wrong ' + r.stdout);
    const run = (args) => { const x = spawnSync(process.execPath, [__filename, ...args], { env: { ...process.env, COMPANION_SESSION_MEMORY_DIR: data }, encoding: 'utf8' }); if (x.status !== 0) throw new Error(x.stderr); return JSON.parse(x.stdout); };
    const s = run(['search', '--query', '第一次 对话', '--role', 'assistant']);
    if (s.matchedMessages !== 1 || !s.results[0].snippet.includes('第一次对话')) throw new Error('search wrong');
    const ss = run(['search', '--query', 'secret']);
    if (ss.matchedMessages !== 0) throw new Error('reasoning leaked into index');
    const sh = run(['show', '--session', 't1']);
    if (sh.messages.length !== 2) throw new Error('show wrong');
    console.log('session-memory selftest OK: build+search+role+show, reasoning/system excluded');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function usage() {
  console.log(`旧会话记忆索引（只读 DSH 会话存档；不依赖插件层）
  build                         扫描会话存档重建本地文字索引
  search --query <词...> [--role user|assistant] [--limit 8] [--after YYYY-MM-DD] [--before YYYY-MM-DD] [--any]
  show --session <id或片段> | --title <标题词> [--role ...] [--limit 40]
  recent [--limit 10] [--role user|assistant]
  list [--query <标题/cwd关键词>] [--limit 20]
  selftest                      用临时目录自测（不读写真实数据）
  --help
配置：COMPANION_SESSION_ARCHIVE_DIR（默认 <dataDir>/dsh-sessions）、COMPANION_SESSION_MEMORY_DIR（默认 <dataDir>/session-memory）、COMPANION_TZ，或 tools/config.json / --config <file>。
说明：只索引用户原话 + 助手最终回复文字；不含 reasoning、工具输出、系统提示。只在本机，不写入源存档。`);
}
try {
  const rawArgv = process.argv.slice(2);
  if (rawArgv.includes('--help') || rawArgv.includes('-h') || rawArgv[0] === 'help') { usage(); process.exit(0); }
  const cfg = loadConfig();
  ARCHIVE_DIR = cfg.paths.sessionArchiveDir;
  DATA_DIR = cfg.paths.sessionMemoryDir;
  SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
  MESSAGES_FILE = path.join(DATA_DIR, 'messages.jsonl');
  STATS_FILE = path.join(DATA_DIR, 'stats.json');
  TZ = cfg.timezone;

  const argv = cfg.args; const args = { _: [] };
  for (let i = 0; i < argv.length; i++) { const s = argv[i]; if (!s.startsWith('--')) { args._.push(s); continue; } const eq = s.indexOf('='); let k, v; if (eq > 0) { k = s.slice(2, eq); v = s.slice(eq + 1); } else { k = s.slice(2); if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) v = argv[++i]; else v = true; } args[k] = v; }
  const cmd = args._[0] || 'help'; let result;
  if (cmd === 'build') result = cmdBuild(args);
  else if (cmd === 'search') result = cmdSearch(args);
  else if (cmd === 'recent') result = cmdRecent(args);
  else if (cmd === 'show') result = cmdShow(args);
  else if (cmd === 'list') result = cmdList(args);
  else if (cmd === 'selftest') { selftest(); process.exit(0); }
  else { usage(); process.exit(cmd === 'help' ? 0 : 2); }
  console.log(JSON.stringify(result, null, 2));
} catch (e) { console.error(JSON.stringify({ ok: false, error: e.message })); process.exit(1); }
