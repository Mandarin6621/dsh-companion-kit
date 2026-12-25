// 插件层纯模块离线冒烟：不连 QQ、不连 DSH 宿主、不联网。
// 把不依赖宿主的模块直接载入，在系统临时目录里用虚构数据跑一遍读写，跑完自动删除。
// 用法：node tests/plugin-smoke.mjs [--keep]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'plugin', 'dsh-onebot-qq', 'lib');
const KEEP = process.argv.includes('--keep');
const WS = path.join(os.tmpdir(), 'companion-plugin-smoke-' + process.pid + '-' + Date.now());
const T = Date.parse('2026-12-25T06:30:00Z');

fs.mkdirSync(WS, { recursive: true });

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}
const imp = (name) => import(pathToFileURL(path.join(LIB, name)).href);
const exists = (p) => fs.existsSync(p);
const lines = (p) => (exists(p) ? fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).length : -1);

// ---------------------------------------------------------------- emotion
try {
  const { EmotionEngine, EMOTION_ATOMS, ATOM_KEYS, applySignedDelta, clamp01, DISPLAY_THRESHOLD } = await imp('emotion.js');
  check('emotion.js 导入 + 导出齐全', Array.isArray(ATOM_KEYS) && ATOM_KEYS.length === 38 && typeof applySignedDelta === 'function', `atoms=${ATOM_KEYS.length}`);
  check('emotion 纯函数', clamp01(2) === 1 && clamp01(-1) === 0 && applySignedDelta(0, 0.1) > 0);
  const file = path.join(WS, 'emotion/v3/state.json');
  const emo = new EmotionEngine({ file });
  check('EmotionEngine 构造（全新状态，惰性建文件）', emo.state && Array.isArray(ATOM_KEYS), `state exists before first write=${exists(file)}`);
  const s1 = emo.feel('喜悦', 0.6, '试装冒烟：被接纳', T);
  check('EmotionEngine 首次写入后 state.json 落盘', exists(file));
  check('EmotionEngine.feel 生效', Array.isArray(s1.activeEmotions) && s1.activeEmotions.length > 0, s1.activeEmotions.map(e => e.name + '=' + e.valueLabel).join(','));
  const s2 = emo.observeUserMessage('今天好开心，谢谢你一直陪着我。', { now: T + 60000, episodeId: 'ep-smoke-1' });
  check('observeUserMessage 返回快照', s2 && typeof s2 === 'object');
  const prompt = emo.renderPrompt(T + 120000);
  check('renderPrompt 输出非空', typeof prompt === 'string' && prompt.length > 20, `len=${prompt?.length}`);
  check('emotion history 落盘', lines(path.join(WS, 'emotion/v3/history.jsonl')) >= 2, `lines=${lines(path.join(WS, 'emotion/v3/history.jsonl'))}`);
} catch (e) { check('emotion 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- body
try {
  const { BodyEngine, autoObserveGain } = await imp('body.js');
  const dir = path.join(WS, 'body');
  const body = new BodyEngine({ dir });
  const st0 = body.status(T);
  check('BodyEngine 构造 + status', typeof st0.energy === 'number' && typeof st0.labels?.energy === 'string', JSON.stringify({ energy: st0.energy, sleepiness: st0.sleepiness }));
  check('autoObserveGain 低精力折扣', autoObserveGain(0.2) < 1);
  body.note('inbound', T + 1000);
  body.note('outbound', T + 2000);
  body.note('heartbeat', T + 3000);
  const st1 = body.status(T + 4000);
  check('BodyEngine.note 计数', st1.counts.inbound === 1 && st1.counts.outbound === 1 && st1.counts.heartbeat === 1, JSON.stringify(st1.counts));
  const p = body.renderPrompt(T + 5000);
  check('BodyEngine.renderPrompt', typeof p === 'string' && p.length > 0, `len=${p?.length}`);
  check('body 落盘', exists(path.join(dir, 'state.json')) && lines(path.join(dir, 'history.jsonl')) >= 3, `history=${lines(path.join(dir, 'history.jsonl'))}`);
} catch (e) { check('body 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- ledger
let ledgerFile = '';
try {
  const { ExperienceLedger } = await imp('ledger.js');
  const ledger = new ExperienceLedger({ dir: path.join(WS, 'experience') });
  ledgerFile = ledger.file;
  const a = ledger.recordInbound({ chatId: 'private:10001', messageId: 'm1', text: '今天好累，不过看到你就开心', at: T, nickname: '测试用户' });
  const b = ledger.recordExpression({ chatId: 'private:10001', messageId: 'm2', segments: [{ type: 'text', data: { text: '辛苦啦，先歇一会儿。' } }], at: T + 1000 });
  const c = ledger.recordInbound({ chatId: 'private:10001', messageId: 'm3', text: '谢谢你', at: T + 60000 });
  const d = ledger.recordFeeling({ chatId: 'private:10001', data: { feelings: [{ name: '喜悦', intensity: 0.6 }], why: '冒烟' }, at: T + 61000 });
  check('ExperienceLedger 三个记录方法', !!a?.episodeId && !!b && !!c && !!d, JSON.stringify({ a: a?.episodeId, b, c: c?.episodeId, d }));
  check('ledger.jsonl 落盘', lines(ledgerFile) >= 4, `lines=${lines(ledgerFile)}`);
} catch (e) { check('ledger 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- gate
try {
  const { GateJournal } = await imp('gate.js');
  if (!ledgerFile) throw new Error('ledgerFile missing');
  const gate = new GateJournal({ file: ledgerFile, now: () => T });
  const g1 = gate.record({ chatId: 'private:10001', choice: '回', confidence: 0.7, why: '想接住这句话', at: T + 500 });
  const g2 = gate.record({ chatId: 'private:10001', choice: '等', confidence: 0.4, why: '先缓一缓', at: T + 600 });
  const rev = gate.review({ id: g1.id, verdict: '准', note: '后来回得合适', at: T + 70000 });
  const det = gate.detail(g1.id);
  const list = gate.recent({ limit: 10 });
  const stats = gate.stats();
  check('GateJournal record/review/recent/stats', !!g1.id && !!g2.id && rev.ok === true && !!det && Array.isArray(list) && list.length >= 2 && stats && typeof stats === 'object', `recent=${list?.length}`);
  const p = gate.renderPrompt('private:10001', T + 71000);
  check('GateJournal.renderPrompt', typeof p === 'string' && p.length > 0, `len=${p?.length}`);
  check('gate 事件写入同一本 ledger', lines(ledgerFile) >= 4 + 3, `lines=${lines(ledgerFile)}`);
} catch (e) { check('gate 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- language
let langSnap = null;
try {
  const { LanguageEngine } = await imp('language.js');
  const dir = path.join(WS, 'language');
  const lang = new LanguageEngine({ dir, now: () => T });
  const r1 = lang.addItem({ kind: '整句原话', content: '今天也辛苦啦', source: '我的尝试' });
  const r2 = lang.addItem({ kind: '习惯', content: '被道谢时说「不客气呀」', source: '我的尝试' });
  check('LanguageEngine.addItem', r1.ok === true && r2.ok === true, JSON.stringify({ a: r1.ok, b: r2.ok, why: r1.reason || r2.reason }));
  const fb = lang.recordFeedback({ result: '管用', content: '今天也辛苦啦', note: '冒烟' });
  check('LanguageEngine.recordFeedback', fb.ok === true, `ok=${fb.ok}`);
  const st = lang.stats();
  check('LanguageEngine.stats', st.total >= 2, JSON.stringify({ total: st.total, active: st.active }));
  const emoSnap = { activeEmotions: [{ name: '喜悦', value: 0.4 }], values: {} };
  const p = lang.renderPrompt(emoSnap, { chatId: 'private:10001' });
  check('LanguageEngine.renderPrompt', typeof p === 'string', `len=${p?.length}`);
  check('language 落盘', exists(path.join(dir, 'state.json')) && lines(path.join(dir, 'history.jsonl')) >= 1, `history=${lines(path.join(dir, 'history.jsonl'))}`);
  langSnap = lang.stats();
} catch (e) { check('language 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }
void langSnap;

// ---------------------------------------------------------------- thought book
try {
  const { ThoughtBook } = await imp('thought-book.js');
  const dir = path.join(WS, 'thoughts');
  const tb = new ThoughtBook({ dir });
  const a = tb.add({ text: '想问他今天过得怎么样', want: '想问问' }, T);
  const id = a.thought.id;
  const b = tb.setStatus(id, 'spoken', '已经问了', T + 1000);
  const s = tb.summary();
  check('ThoughtBook add/setStatus/summary', a.ok === true && b.ok === true && s.total === 1 && s.spoken === 1, JSON.stringify(s));
  const list = tb.list({ status: 'all', limit: 5 });
  check('ThoughtBook list', Array.isArray(list) && list.length === 1);
  const p = tb.renderPrompt(T + 2000);
  check('ThoughtBook.renderPrompt', typeof p === 'string', `len=${p?.length}`);
  check('thoughts/book.jsonl 落盘', lines(path.join(dir, 'book.jsonl')) >= 2);
} catch (e) { check('thought-book 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- memory box
try {
  const { MemoryBox } = await imp('memory-box.js');
  const dir = path.join(WS, 'memory-box');
  const box = new MemoryBox({ dir, ledgerFile });
  const raw = box.recordRaw({ speaker: '你', certainty: '原话', text: '今天也辛苦啦', source: '冒烟' });
  const ev = box.recordEvent({ shortName: '试装冒烟', what: '一次离线冒烟对话', whoPresent: ['你', '我'], about: ['试装'] });
  const stats = box.stats(T + 1000);
  check('MemoryBox recordRaw/recordEvent/stats', raw.ok === true && ev && stats.raws >= 1 && stats.events >= 1, JSON.stringify({ raws: stats.raws, events: stats.events }));
  const rec = box.recall({ query: '试装', limit: 5 });
  check('MemoryBox.recall', rec.ok === true, `count=${rec.count}`);
  const sync = box.syncFromLedger();
  check('MemoryBox.syncFromLedger（读 ledger.jsonl）', sync && typeof sync === 'object', JSON.stringify(sync).slice(0, 200));
  check('memory-box/box.jsonl 落盘', lines(path.join(dir, 'box.jsonl')) >= 2);
} catch (e) { check('memory-box 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- heartbeat ledger + dnd
try {
  const hb = await imp('heartbeat.js');
  const dir = path.join(WS, 'heartbeat');
  const led = new hb.HeartbeatLedger({ dir });
  const SLOT = Date.parse('2026-12-25T05:30:00Z'); // 13:30 Asia/Shanghai，在时刻表里
  const rec = { v: 1, at: new Date(SLOT).toISOString(), atMs: SLOT, taskType: 'heartbeat', taskLabel: '自由心跳', result: 'silent', localDate: '2026-12-25', localTime: '13:30' };
  check('HeartbeatLedger.append', led.append(rec) === true);
  const recs = hb.readHeartbeatRecords(led.file);
  check('readHeartbeatRecords', Array.isArray(recs) && recs.length === 1);
  const audit = hb.auditHeartbeat(recs, { days: 1, now: T });
  check('auditHeartbeat days=1（13:30 槽位应命中 silent）', audit && audit.totals && audit.totals.expected === 10 && audit.totals.recorded === 1 && audit.totals.silent === 1, JSON.stringify(audit.totals));
  const text = hb.formatHeartbeatAudit(audit);
  check('formatHeartbeatAudit', typeof text === 'string' && text.length > 0, `len=${text?.length}`);
  check('classifyScheduledPrompt', hb.classifyScheduledPrompt('【自由心跳｜测试】现在想说什么都可以').taskType === 'heartbeat');
  const pf = path.join(WS, 'qq-setup/state/proactive.json');
  check('resolveProactiveStateFile 默认 = workspacePath/../qq-setup/state/proactive.json',
    hb.resolveProactiveStateFile(path.join(WS, 'ws-x'), '') === path.resolve(WS, 'ws-x', '..', 'qq-setup', 'state', 'proactive.json'));
  const on = hb.applyDndCommand(pf, '1 冒烟测试', T);
  const gate1 = hb.readDndGate(pf, T + 1000);
  const off = hb.applyDndCommand(pf, 'off', T + 2000);
  const gate2 = hb.readDndGate(pf, T + 3000);
  check('DND apply/read 开关', on.ok === true && gate1.active === true && off.ok === true && gate2.active === false, JSON.stringify({ on: on.ok, active1: gate1.active, off: off.ok, active2: gate2.active }));
  const missing = hb.readDndGate(path.join(WS, 'no-such-dnd.json'), T);
  check('DND 文件缺失 → 静音优先', missing.active === true && missing.missing === true, JSON.stringify(missing));
} catch (e) { check('heartbeat 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- lookout
try {
  const { LookoutJournal } = await imp('lookout.js');
  const lk = new LookoutJournal({ file: ledgerFile, now: () => T });
  const r = lk.record({ chatId: 'private:10001', situation: '对方说累了', outlooks: [{ path: '想被安慰', likelihood: '大概', why: '语气低落' }], at: T + 800 });
  const rv = lk.review({ id: r.id, verdict: '准', note: '确实想被安慰', at: T + 80000 });
  const pend = lk.pending({ chatId: 'private:10001' });
  const stats = lk.stats();
  check('LookoutJournal record/review/pending/stats', r.ok === true && rv.ok === true && Array.isArray(pend) && stats && typeof stats === 'object');
  const p = lk.renderPrompt('private:10001', T + 81000);
  check('LookoutJournal.renderPrompt', typeof p === 'string' && p.length > 0, `len=${p?.length}`);
} catch (e) { check('lookout 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- urge
try {
  const { EmotionEngine } = await imp('emotion.js');
  const { UrgeTracker } = await imp('urge.js');
  const emo2 = new EmotionEngine({ file: path.join(WS, 'emotion/v3/state.json') });
  const snap = emo2.snapshot(T + 200000);
  const urge = new UrgeTracker({ file: path.join(WS, 'emotion/urge/state.json'), now: () => T + 200000 });
  const a = urge.scan(snap, T + 200000);
  check('UrgeTracker.scan', a && typeof a === 'object', JSON.stringify(a).slice(0, 200));
  const b = urge.scan(snap, T + 260000);
  check('UrgeTracker.scan 二遍', b && typeof b === 'object');
  urge.recordWake({ reason: '冒烟' }, T + 300000);
  urge.recordEvent('smoke', { note: '冒烟' }, T + 310000);
  check('urge 落盘（recordWake/recordEvent 后）', exists(path.join(WS, 'emotion/urge/state.json')) && lines(path.join(WS, 'emotion/urge/history.jsonl')) === 2);
} catch (e) { check('urge 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- context budget
try {
  const cb = await imp('context-budget.js');
  const o = cb.budgetOptionsFromConfig({});
  check('context-budget 默认值', o.enabled === true && o.maxContextTokens === 350000 && o.maxTurns === 100 && o.maxAgeMs === 14400000, JSON.stringify(o));
  check('budgetOptionsFromConfig <=0 关闭', cb.budgetOptionsFromConfig({ contextAutoResetMaxTurns: 0 }).maxTurns === Infinity);
  check('usageTokens', cb.usageTokens({ totalTokens: 1234 }) === 1234 && cb.usageTokens({ inputTokens: 10, outputTokens: 5 }) === 15);
} catch (e) { check('context-budget 区块异常', false, e.stack?.split('\n').slice(0, 3).join(' | ')); }

// ---------------------------------------------------------------- summary
const failed = results.filter((r) => !r.ok);
console.log(`\nPLUGIN SMOKE SUMMARY: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  for (const f of failed) console.log('FAILED: ' + f.name + (f.detail ? ' — ' + f.detail : ''));
  process.exitCode = 1;
}
if (KEEP) console.log('临时工作区保留在：' + WS);
else fs.rmSync(WS, { recursive: true, force: true });
