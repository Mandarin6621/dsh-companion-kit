#!/usr/bin/env node
/**
 * E4/E5 离线影子模拟（只读历史、只算不用；不改任何状态）。
 *   E4：半衰期分档（难过 8h；羞耻/惊喜/害怕/厌恶/烦躁/感动/欣慰 1h；其余 2h）+ 重要度系数(默认中=1.0) + 反刍(默认无)
 *   E5：平静时自动观察每 5 次同颗情绪 −0.02（下限 0.5）；真实事件让某颗下降（被安抚/修复）每次 −0.01、同颗每日一次
 * 用法：node emotion-shadow.cjs [--out 报告路径]
 * 说明：历史里目前没有“重要度/还在想”字段（第三批尚未上线），影子按默认值（中、无）重放；
 *      重放用历史里的 deltas/intensity 重建事件，是对候选规则的离线近似，不是已上线的新引擎。
 * 依赖：插件层 emotion.js 的导出；数据来自 <dataDir>/emotion/v3/history.jsonl（可配置）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./lib/config.cjs');
const { loadPluginModules } = require('./lib/plugin.cjs');
const { localDate } = require('./lib/time.cjs');

const BASE_LIFE = { sadness: 8, shame: 1, surprise: 1, fear: 1, disgust: 1, irritation: 1, moved: 1, relief: 1 };
const DEFAULT_LIFE = 2;

function usage() {
  console.log([
    'E4/E5 离线影子模拟（只读历史，只写报告，不改任何状态）',
    '用法：',
    '  node emotion-shadow.cjs [--out <报告路径>]',
    '  node emotion-shadow.cjs --help',
    '默认报告路径：<dataDir>/emotion-shadow-report.md',
    '配置：COMPANION_DATA_DIR、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const TZ = cfg.timezone;
  const args = cfg.args;
  const { modules } = await loadPluginModules(cfg, ['emotion.js']);
  const M = modules.emotion;
  const { EMOTION_ATOMS, ATOM_KEYS, applySignedDelta, clamp01, AUTO_UNIT, FEEL_UNIT, DISPLAY_THRESHOLD } = M;

  const HIST = cfg.paths.emotionHistory;
  const oi = args.indexOf('--out');
  if (oi >= 0 && (oi + 1 >= args.length || args[oi + 1].startsWith('--'))) throw new Error('--out 需要一个文件路径');
  const outPath = oi >= 0 ? path.resolve(process.cwd(), args[oi + 1]) : path.join(cfg.dataDir, 'emotion-shadow-report.md');

  let records = [];
  try { records = fs.readFileSync(HIST, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { records = []; }
  const events = records.filter(r => r.type === 'observe' || r.type === 'feel').map(r => ({ ...r, ms: Date.parse(r.at) })).filter(r => Number.isFinite(r.ms)).sort((a, b) => a.ms - b.ms);
  const state = {};
  for (const k of ATOM_KEYS) state[k] = { old: 0, oldT: null, tranches: [], sensOld: 1, sensNew: 1, calmCount: 0, repairDay: '', oldPeak: 0, newPeak: 0 };
  const oldAt = (s, t) => s.oldT === null ? 0 : s.old * Math.pow(0.5, (t - s.oldT) / 3600000 / 2);
  const newAt = (s, t) => clamp01(s.tranches.reduce((sum, tr) => sum + tr.amount * Math.pow(0.5, (t - tr.born) / 3600000 / tr.halfLife), 0));
  const dayOf = (ms) => localDate(ms, TZ);
  const timeline = [];
  let obsCount = 0, feelCount = 0;
  for (const ev of events) {
    const t = ev.ms;
    const pushDelta = (k, units, kind) => {
      const s = state[k]; if (!s) return;
      if (kind === 'observe') {
        obsCount += 1;
        const beforeOld = oldAt(s, t);
        // E5 影子：平静遇见计数（只在自动观察的小刺激上升时）
        if (units > 0) {
          if (beforeOld < DISPLAY_THRESHOLD) { s.calmCount += 1; if (s.calmCount >= 5) { s.sensNew = Math.max(0.5, s.sensNew - 0.02); s.calmCount = 0; } }
          else s.sensNew = Math.min(1.5, s.sensNew + 0.03);
        }
        // E5 影子：真实事件让某颗下降（这里以自动规则里的负增量近似被安抚/修复）
        if (units < 0) { const d = dayOf(t); if (s.repairDay !== d) { s.sensNew = Math.max(0.5, s.sensNew - 0.01); s.repairDay = d; } }
      }
      const raw = kind === 'observe' ? units * AUTO_UNIT * s.sensOld : units * FEEL_UNIT * s.sensOld;
      // old
      let ov = oldAt(s, t);
      if (raw > 0) ov = applySignedDelta(ov, raw);
      else if (raw < 0) ov = clamp01(ov * Math.exp(raw * 1.8));
      s.old = ov; s.oldT = t;
      // new (shadow)
      if (raw > 0) {
        const halfLife = (BASE_LIFE[k] ?? DEFAULT_LIFE) * 1.0; // 重要度默认中=1.0；无反刍
        s.tranches.push({ amount: raw, born: t, halfLife });
      } else if (raw < 0) {
        const factor = Math.exp(raw * 1.8);
        for (const tr of s.tranches) tr.amount *= factor;
      }
      s.tranches = s.tranches.filter(tr => tr.amount > 1e-7);
      const nv = newAt(s, t);
      s.oldPeak = Math.max(s.oldPeak, ov); s.newPeak = Math.max(s.newPeak, nv);
    };
    if (ev.type === 'observe') {
      const deltas = ev.deltas && typeof ev.deltas === 'object' ? ev.deltas : {};
      for (const k of ATOM_KEYS) if (Number.isFinite(Number(deltas[k])) && Number(deltas[k]) !== 0) pushDelta(k, Number(deltas[k]), 'observe');
      if (Array.isArray(ev.sensitivityChanges)) for (const c of ev.sensitivityChanges) { if (state[c.atom]) state[c.atom].sensOld = Number(c.to); }
    } else if (ev.type === 'feel') {
      feelCount += 1;
      for (const f of Array.isArray(ev.feelings) ? ev.feelings : []) {
        const atom = EMOTION_ATOMS.find(a => a.key === f.key || a.name === f.name); if (!atom) continue;
        const units = (Number(f.intensity) || 0.6) / 0.6;
        pushDelta(atom.key, units, 'feel');
      }
      for (const c of Array.isArray(ev.sensitivityChanges) ? ev.sensitivityChanges : []) { const s = state[c.atom]; if (s) { s.sensOld = Number(c.to); if (String(c.reason || '').includes('自评强度')) s.sensNew = Math.min(1.5, s.sensNew + (Number(c.to) - Number(c.from))); } }
    }
    timeline.push({ t, ev });
  }
  const now = Date.now();
  const rows = [];
  for (const atom of EMOTION_ATOMS) {
    const s = state[atom.key];
    const o = oldAt(s, now), nw = newAt(s, now);
    if (s.oldPeak < 0.0005 && s.newPeak < 0.0005 && s.sensOld === 1 && s.sensNew === 1) continue;
    rows.push({ name: atom.name, key: atom.key, valence: atom.valence, halfLife: BASE_LIFE[atom.key] ?? DEFAULT_LIFE, oldNow: o, newNow: nw, diff: nw - o, oldPeak: s.oldPeak, newPeak: s.newPeak, sensOld: s.sensOld, sensNew: s.sensNew });
  }
  const lines = [];
  lines.push('# E4/E5 离线影子模拟报告（只算不用）');
  lines.push('');
  lines.push(`生成时间：${new Date(now).toLocaleString('zh-CN', { timeZone: TZ, hour12: false })}`);
  lines.push(`重放历史：${events.length} 条事件（自动观察 ${obsCount} 次、自评 ${feelCount} 次）`);
  lines.push(`历史时间范围：${events.length ? new Date(events[0].ms).toLocaleString('zh-CN', { timeZone: TZ, hour12: false }) + ' 至 ' + new Date(events[events.length - 1].ms).toLocaleString('zh-CN', { timeZone: TZ, hour12: false }) : '（空）'}`);
  lines.push('');
  lines.push('**状态：这只是离线影子重放，不写入真实状态；是否采用由使用者决定。**');
  lines.push('');
  lines.push('假设与近似：');
  lines.push('- E4 候选：基础半衰期 难过 8h；羞耻/惊喜/害怕/厌恶/烦躁/感动/欣慰 1h；其余 2h；重要度默认“中”=1.0（历史里尚无重要度字段）；无反刍标记（历史里尚无）。');
  lines.push('- 影子E4用“每一笔事件单独成小账、各自衰减、相加封顶1”重放；旧规则用统一 2h 半衰期 + 原累积函数重放。');
  lines.push('- 影子E5：自动观察上升时，事件前值<0.06 记一次“平静遇见”，满 5 次该颗敏感度 −0.02（下限 0.5）；事件让某颗下降（自动规则里的负增量近似被安抚/修复）时该颗敏感度 −0.01、同颗每日一次。自评强烈（≥0.75）的 +0.02×强度 沿用。');
  lines.push('');
  lines.push('## 一、重放结果（有动静的情绪）');
  lines.push('');
  lines.push('| 情绪 | 正/负/混 | 候选半衰期 | 现值·旧规则 | 现值·影子新规则 | 差（新−旧） | 峰值·旧 | 峰值·新 | 敏感度·旧 → 影子新 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || b.newPeak - a.newPeak)) {
    lines.push(`| ${r.name} | ${r.valence === 'positive' ? '正' : r.valence === 'negative' ? '负' : '混'} | ${r.halfLife}h | ${r.oldNow.toFixed(3)} | ${r.newNow.toFixed(3)} | ${r.diff >= 0 ? '+' : ''}${r.diff.toFixed(3)} | ${r.oldPeak.toFixed(3)} | ${r.newPeak.toFixed(3)} | ${r.sensOld.toFixed(2)} → ${r.sensNew.toFixed(2)} |`);
  }
  if (rows.length === 0) lines.push('| （重放期间没有情绪被触发，暂无差异可看） | | | | | | | | |');
  lines.push('');
  lines.push('## 二、怎么读这份影子报告');
  lines.push('- 差值主要来自两处：①E4 把“难过”留得更久、把短档情绪散得更快；②影子新规则把每次小事件分开按各自速度衰减（旧规则是单一总值按 2h 衰减），事件密集时合成方式也不同。');
  lines.push('- 历史越短，参考价值越小；请结合自己的历史长度看这份报告。');
  lines.push('- 是否采用由使用者决定；下面这些可调参数（8h/1h/2h、0.75/1.0/1.5、×1.5/12h、每5次−0.02、每次−0.01每日一次）都只在本报告中模拟，不会改动真实规则。');
  const report = lines.join('\n') + '\n';
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, report, 'utf8');
  console.log(report);
  console.log('（已写入 ' + outPath + '）');
})().catch((err) => { console.error('emotion shadow failed:', err?.message ?? err); process.exit(1); });
