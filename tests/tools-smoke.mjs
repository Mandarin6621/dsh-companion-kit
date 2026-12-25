// 离线工具冒烟：不联网、不碰真实数据，只在仓库的虚构示例上跑 tools/ 的只读命令。
// 检查：11 个工具的 --help；示例的 14 条只读预览；session-memory 自测；selfcheck 在临时副本上运行；
// 最后核对 examples/ 前后完全没被改动（只读承诺）。
// 用法：node tests/tools-smoke.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = path.join(ROOT, 'tools');
const CFG = 'examples/preview.config.json';
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 240) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + String(detail).slice(0, 240) : ''));
}
function run(toolFile, args, opts = {}) {
  return spawnSync(process.execPath, [path.join(TOOLS, toolFile), ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024, ...opts,
  });
}
function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
}
function snapshotDir(dir) {
  const out = {};
  (function walk(d) {
    for (const ent of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  })(dir);
  return out;
}

const EXAMPLES_DIR = path.join(ROOT, 'examples');
const before = snapshotDir(EXAMPLES_DIR);

// 1) 全部工具的 --help 退出 0、有输出、不留数据
const toolFiles = fs.readdirSync(TOOLS).filter((f) => f.endsWith('.cjs')).sort();
for (const f of toolFiles) {
  const r = run(f, ['--help']);
  check('--help ' + f, r.status === 0 && String(r.stdout || '').trim().length > 0, r.status === 0 ? firstLine(r.stdout) : (r.stderr || r.error || '').toString().slice(0, 160));
}
check('工具数量为 11', toolFiles.length === 11, '实际=' + toolFiles.length);

// 2) 虚构示例的 14 条只读预览（与 examples/README.md 一致）
const previews = [
  ['emotion.cjs', ['--config', CFG, '--digest', '2026-12-23'], '情绪轨迹'],
  ['emotion.cjs', ['--config', CFG, '--digest', '2026-12-24'], ''],
  ['emotion.cjs', ['--config', CFG, '--audit', '--date', '2026-12-23'], ''],
  ['body.cjs', ['--config', CFG], ''],
  ['urge.cjs', ['--config', CFG, 'history'], ''],
  ['gate.cjs', ['--config', CFG, 'recent', '--n', '3'], ''],
  ['gate.cjs', ['--config', CFG, 'stats'], ''],
  ['ledger.cjs', ['--config', CFG, 'stats'], '39'],
  ['ledger.cjs', ['--config', CFG, 'audit', '--date', '2026-12-23'], ''],
  ['language.cjs', ['--config', CFG, 'status'], '6'],
  ['language.cjs', ['--config', CFG, 'list', '--all'], ''],
  ['language.cjs', ['--config', CFG, 'heard'], ''],
  ['language.cjs', ['--config', CFG, 'audit'], ''],
  ['heartbeat.cjs', ['--config', CFG, '--audit', '--days', '3'], ''],
];
for (const [tool, args, expect] of previews) {
  const r = run(tool, args);
  const out = String(r.stdout || '');
  const ok = r.status === 0 && out.trim().length > 0 && (!expect || out.includes(expect));
  check('示例预览 ' + tool + ' ' + args.filter((a) => a !== '--config' && a !== CFG).join(' '), ok, r.status === 0 ? firstLine(out) : ((r.stderr || '') + String(r.error || '')).slice(0, 200));
}

// 3) 自带自测：旧会话记忆索引（只在临时目录里做 build + search + show + role）
{
  const r = run('session-memory.cjs', ['selftest']);
  check('session-memory.cjs selftest', r.status === 0 && /selftest OK/i.test(String(r.stdout || '')), r.status === 0 ? firstLine(r.stdout) : (r.stderr || '').slice(0, 200));
}

// 4) selfcheck 只在示例的临时副本上跑，不写仓库里的示例
{
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-tools-smoke-'));
  try {
    const ws = path.join(tmpRoot, 'workspace');
    fs.cpSync(path.join(EXAMPLES_DIR, 'workspace'), ws, { recursive: true });
    const cfgFile = path.join(tmpRoot, 'smoke.config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
      dataDir: ws,
      pluginDir: path.join(ROOT, 'plugin', 'dsh-onebot-qq', 'lib'),
      timezone: 'Asia/Shanghai',
    }, null, 2), 'utf8');
    const r = run('selfcheck.cjs', ['--config', cfgFile]);
    const dataDir = path.join(ws, 'selfcheck', '_data');
    const snaps = fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((f) => f.endsWith('.json')) : [];
    check('selfcheck.cjs（示例临时副本）', r.status === 0 && snaps.length >= 1, r.status === 0 ? `输出快照=${snaps.join(',')}；` + firstLine(r.stdout) : (r.stderr || '').slice(0, 200));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// 5) 只读核对：examples/ 的每个文件、每字节都没变
const after = snapshotDir(EXAMPLES_DIR);
const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
check('examples/ 全过程未被改动（只读）', changed.length === 0, changed.length ? ('被改动：' + changed.join(', ')) : `${Object.keys(before).length} 个文件哈希一致`);

const failed = results.filter((r) => !r.ok);
console.log(`\nTOOLS SMOKE SUMMARY: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  for (const f of failed) console.log('FAILED: ' + f.name + (f.detail ? ' — ' + f.detail : ''));
  process.exitCode = 1;
}
