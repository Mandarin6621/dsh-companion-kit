#!/usr/bin/env node
/**
 * 心跳（heartbeat）小账本审计（只读）。
 * 用法：node heartbeat.cjs --audit [--days 7] [--json]
 * 账本：<dataDir>/heartbeat/history.jsonl（可用配置覆盖）。
 * 说明：对照插件层提供的固定时刻表（自由心跳 + 每日日记），
 *      分清「到点没醒」「醒了选择沉默」「被 DND 硬闸拦下」「发出去」。
 *      这本账只给自己照镜子：不统计「主动率」，不因为沉默扣任何东西。
 * 依赖：插件层 heartbeat.js 的 readHeartbeatRecords、auditHeartbeat、formatHeartbeatAudit。
 */
const { loadConfig } = require('./lib/config.cjs');
const { loadPlugin } = require('./lib/plugin.cjs');

function usage() {
  console.log([
    '心跳（heartbeat）小账本审计（只读）',
    '用法：',
    '  node heartbeat.cjs --audit [--days 7] [--json]',
    '  node heartbeat.cjs --help',
    '配置：COMPANION_HEARTBEAT_FILE、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const args = cfg.args;
  if (!args.includes('--audit') && !args.includes('--json')) {
    usage();
    process.exitCode = 2;
    return;
  }
  const { readHeartbeatRecords, auditHeartbeat, formatHeartbeatAudit } = await loadPlugin(cfg, 'heartbeat.js');
  const di = args.indexOf('--days');
  const days = di >= 0 ? Number(args[di + 1]) || 7 : 7;
  const report = auditHeartbeat(readHeartbeatRecords(cfg.paths.heartbeatFile), { days });
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else console.log(formatHeartbeatAudit(report));
})().catch((error) => { console.error('heartbeat audit failed:', error?.message ?? error); process.exit(1); });
