#!/usr/bin/env node
/**
 * 情绪条（urge）：看现在最高哪颗情绪、在第几档。只读，不改任何情绪值或状态。
 * 用法：node urge.cjs [status|json|history]
 * 档位（数值由插件层 urge.js 的导出决定）：
 *   如常     ：主动基准按 probabilityForBand 返回
 *   上头     ：主动概率提高，话还带着掂量
 *   忍无可忍 ：主动 100%，表达关让位
 * 依赖：插件层 emotion.js（EmotionEngine）与 urge.js（topEmotion、bandOfValue、probabilityForBand 等）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./lib/config.cjs');
const { loadPluginModules } = require('./lib/plugin.cjs');

function usage() {
  console.log([
    '情绪条（urge）查看工具（只读）',
    '用法：',
    '  node urge.cjs [status|json|history]',
    '  node urge.cjs --help',
    '配置：COMPANION_DATA_DIR、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const args = cfg.args;
  const { modules } = await loadPluginModules(cfg, ['emotion.js', 'urge.js']);
  const { EmotionEngine } = modules.emotion;
  const { topEmotion, bandOfValue, probabilityForBand } = modules.urge;
  const urgeThreshold = Number.isFinite(modules.urge.URGE_THRESHOLD) ? modules.urge.URGE_THRESHOLD : 0.75;
  const overdriveThreshold = Number.isFinite(modules.urge.OVERDRIVE_THRESHOLD) ? modules.urge.OVERDRIVE_THRESHOLD : 0.85;
  const urgeP = Number.isFinite(modules.urge.URGE_PROACTIVE_P) ? modules.urge.URGE_PROACTIVE_P : 0.9;
  const overdriveP = Number.isFinite(modules.urge.OVERDRIVE_P) ? modules.urge.OVERDRIVE_P : 1.0;

  const eng = new EmotionEngine({ file: cfg.paths.emotionState, log: () => {} });
  const now = Date.now();
  const snap = eng.snapshot(now);
  const top = topEmotion(snap);
  const band = bandOfValue(top?.value ?? 0);
  const p = probabilityForBand(band);
  const stateFile = path.join(cfg.paths.urgeDir, 'state.json');
  const historyFile = path.join(cfg.paths.urgeDir, 'history.jsonl');
  let trackerState = null;
  try { trackerState = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* not yet */ }
  if (args[0] === 'json') {
    console.log(JSON.stringify({ now: new Date(now).toISOString(), top, band, proactiveProbability: p, trackerState }, null, 2));
    return;
  }
  const th = Math.round(urgeThreshold * 100);
  const od = Math.round(overdriveThreshold * 100);
  const urgePct = Math.round(urgeP * 100);
  const overdrivePct = Math.round(overdriveP * 100);
  const bandText = band === 'overdrive'
    ? `忍无可忍（${od}–100）→ 主动 ${overdrivePct}%，表达关让位`
    : band === 'urge'
      ? `上头（${th}–${od}）→ 主动 ${urgePct}%，话还掂量`
      : `如常（0–${th}）→ 主动基准 ${Math.round(p * 100)}%`;
  console.log(`情绪条｜${new Date(now).toLocaleString('zh-CN', { timeZone: cfg.timezone, hour12: false })}`);
  if (top) console.log(`  最高：「${top.name}」 强度 ${top.value.toFixed(2)}（条上 ${(top.value * 100).toFixed(1)}）`);
  else console.log('  最高：此刻没有冒头的情绪');
  console.log(`  档位：${bandText}`);
  console.log(`  在线上（≥${th}，已布防/已叫过）：${trackerState && Array.isArray(trackerState.above) ? (trackerState.above.join('、') || '无') : '无记录'}`);
  console.log(`  上次叫醒：${trackerState?.lastWakeAt || '还没有过'}`);
  if (args[0] === 'history') {
    try {
      const lines = fs.readFileSync(historyFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-10);
      for (const line of lines) {
        try { const r = JSON.parse(line); console.log(`  ${r.at} ${r.type}｜${r.name || ''} ${r.value ?? r.before ?? ''} band=${r.band ?? ''} p=${r.p ?? ''} hit=${r.hit ?? ''}`); } catch { /* skip */ }
      }
    } catch { console.log('  （还没有小账）'); }
  }
  if (snap.activeEmotions.length > 1) {
    console.log('  其余冒头：' + snap.activeEmotions.slice(1, 5).map(e => `${e.name} ${e.value.toFixed(2)}`).join('、'));
  }
})().catch(error => { console.error('urge status failed:', error?.message ?? error); process.exit(1); });
