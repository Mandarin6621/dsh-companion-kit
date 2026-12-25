#!/usr/bin/env node
/**
 * 状态节律（body）：查看四个模拟变量现在走到哪了。
 * 用法：node body.cjs [status|json]
 * 只读；不会改动 <dataDir>/body/state.json（status 按当前时间投影）。
 * 说明：模拟节律不是真实生理测量；注入与情绪联动由插件层按设置处理。
 * 依赖：插件层 body.js 的 BodyEngine。
 */
const fs = require('node:fs');
const { loadConfig } = require('./lib/config.cjs');
const { loadPlugin } = require('./lib/plugin.cjs');

function usage() {
  console.log([
    '状态节律（body）查看工具（只读）',
    '用法：',
    '  node body.cjs [status|json]',
    '  node body.cjs --help',
    '配置：COMPANION_DATA_DIR、COMPANION_BODY_DIR、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const args = cfg.args;
  const { BodyEngine } = await loadPlugin(cfg, 'body.js');
  const engine = new BodyEngine({ dir: cfg.paths.bodyDir, log: () => {} });
  const now = Date.now();
  const s = engine.status(now);
  if (args[0] === 'json') { console.log(JSON.stringify(s, null, 2)); return; }
  const local = new Date(now).toLocaleString('zh-CN', { timeZone: cfg.timezone, hour12: false });
  console.log(`状态节律（模拟变量，不是真实生理测量）｜${local}`);
  console.log(`  精力    ${s.energy.toFixed(2)}（${s.labels.energy}）`);
  console.log(`  困倦    ${s.sleepiness.toFixed(2)}（${s.labels.sleepy}）`);
  console.log(`  想说话  ${s.social.toFixed(2)}（${s.labels.social}）`);
  console.log(`  兴致    ${s.curiosity.toFixed(2)}（${s.labels.curiosity}）`);
  console.log(`  记过：来消息 ${s.counts.inbound} 条、发出去 ${s.counts.outbound} 条、心跳醒来 ${s.counts.heartbeat} 次`);
  // 最近 3 条历史
  try {
    const lines = fs.readFileSync(engine.historyFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-3);
    if (lines.length) {
      console.log('  最近变动：');
      for (const line of lines) {
        try {
          const r = JSON.parse(line);
          console.log(`    ${r.at} ${r.event}｜精力 ${r.energy} 困倦 ${r.sleepiness} 想说话 ${r.social} 兴致 ${r.curiosity}`);
        } catch { /* skip */ }
      }
    }
  } catch { /* no history */ }
  console.log('（这些变量只是参考，不替使用者做决定；是否注入、是否与情绪联动由插件层设置决定。）');
})().catch(error => { console.error('body status failed:', error?.message ?? error); process.exit(1); });
