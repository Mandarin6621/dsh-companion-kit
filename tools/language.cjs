#!/usr/bin/env node
/**
 * 用语本（phrasing，语言模块 v2《活字》）查看工具：只读。
 * 所有子命令都在临时副本上构造引擎，不会改写数据目录里的状态。
 * 用法：
 *   node language.cjs status [--json]
 *   node language.cjs list [--all] [--json]
 *   node language.cjs preview [--emotion 温暖,期待] [--text "最近一句来话"]
 *   node language.cjs audit [--json]
 *   node language.cjs metrics [--json]
 *   node language.cjs heard [--json]
 *   node language.cjs daily-brief [--date YYYY-MM-DD]   （晚间日记前「每日收字」的材料摘要，只读）
 * 依赖：插件层 language.js 的 LanguageEngine 等导出；数据目录默认为 <dataDir>/language（可用配置覆盖）。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('./lib/config.cjs');
const { loadPlugin } = require('./lib/plugin.cjs');
const { localDate, localDateTime } = require('./lib/time.cjs');

function usage() {
  console.log([
    '用语本（phrasing）查看工具（只读；在临时副本上操作，不改数据目录）',
    '用法：',
    '  node language.cjs status [--json]',
    '  node language.cjs list [--all] [--stage sprout|common|sediment|dormant|muted] [--json]',
    '  node language.cjs preview [--emotion 温暖,期待] [--text "最近一句来话"]',
    '  node language.cjs audit [--json]',
    '  node language.cjs metrics',
    '  node language.cjs heard [--json]',
    '  node language.cjs daily-brief [--date YYYY-MM-DD]',
    '  node language.cjs --help',
    '配置：COMPANION_DATA_DIR、COMPANION_PHRASING_DIR、COMPANION_LEDGER_FILE、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const TZ = cfg.timezone;
  const DIR = cfg.paths.phrasingDir;
  const LEDGER = cfg.paths.ledgerFile;
  const args = cfg.args;
  const cmd = args[0] || 'status';
  const json = args.includes('--json');
  const argOf = (name) => { const i = args.indexOf(name); return i >= 0 ? String(args[i + 1] ?? '') : ''; };

  const { LanguageEngine, LANGUAGE_KIND_LABELS, STAGE_LABELS, POSE_DIMENSIONS } = await loadPlugin(cfg, 'language.js');

  function localDateOf(value = new Date()) {
    if (value instanceof Date) return localDate(value.getTime(), TZ);
    if (typeof value === 'number') return localDate(value, TZ);
    const ms = Date.parse(String(value));
    return Number.isFinite(ms) ? localDate(ms, TZ) : String(value || '');
  }
  function localLocal(iso) {
    try {
      const ms = typeof iso === 'number' ? iso : Date.parse(String(iso));
      if (!Number.isFinite(ms)) return String(iso || '');
      return localDateTime(ms, TZ);
    } catch { return String(iso || ''); }
  }

  // 只读保障：把 state.json 复制到临时目录，再让插件引擎加载临时副本。
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phrasing-cli-'));
  try {
    try {
      const src = path.join(DIR, 'state.json');
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmpDir, 'state.json'));
    } catch { /* 读取失败时按空状态处理 */ }
    const engine = new LanguageEngine({ dir: tmpDir });

    if (cmd === 'status') {
      const stats = engine.stats();
      if (json) { console.log(JSON.stringify({ stats, metrics: engine.metrics(), poseDimensions: POSE_DIMENSIONS }, null, 2)); return; }
      console.log('用语本（phrasing）v2《活字》状态');
      console.log(`条目总数 ${stats.total}：${Object.entries(LANGUAGE_KIND_LABELS).map(([k, label]) => label + ' ' + (stats.byKind[k] || 0)).join('、')}`);
      console.log(`按阶段：${Object.entries(STAGE_LABELS).map(([k, label]) => label + ' ' + (stats.byStage[k] || 0)).join('、')}`);
      console.log(`按来路：${Object.entries(stats.byOrigin).map(([k, v]) => ({ taught: '他人教的', heard: '听来的', coined: '自创/自己的尝试', other: '其他' }[k] || k) + ' ' + v).join('、')}`);
      console.log(`还能用（未被停用、强度≥0.2、非休眠/沉淀）${stats.active} 条，已停用 ${stats.muted} 条，回响 ${stats.feedbackCount} 条，听过区 ${stats.heardCount} 条`);
      console.log(`用过：共 ${stats.usage.usesTotal} 次，用过的活跃条目 ${stats.usage.usedEver} 条（覆盖 ${Math.round(stats.usage.usageCoverageAll * 100)}%；近 7 天 ${stats.usage.used7d} 条，覆盖 ${Math.round(stats.usage.usageCoverage7d * 100)}%），休息中 ${stats.usage.restNow} 条`);
      const s = stats.sprout;
      console.log(`新芽：当前 ${s.current} 条；累计首次用上 ${s.usedTotal} 条（24 小时内 ${s.usedWithin24h}，48 小时内 ${s.usedWithin48h}，中位 ${s.medianFirstUseHours ?? '—'} 小时）`);
      console.log(`今日（${stats.daily.date}）：每日收字新增 ${stats.daily.newCount}/5，处置 ${stats.daily.disposeCount}`);
      console.log('姿态维度（空槽，只有名字没有预设值）：' + POSE_DIMENSIONS.join('、'));
      return;
    }
    if (cmd === 'list') {
      const now = Date.now();
      const wantAll = args.includes('--all');
      const stage = argOf('--stage');
      let items = engine.state.items.map(it => ({ ...it, effectiveStrength: Math.round(engine.effectiveStrength(it, now) * 1000) / 1000 }));
      if (stage) items = items.filter(it => it.stage === stage);
      const shown = wantAll ? items : items.filter(it => !it.muted && it.stage !== 'dormant' && it.stage !== 'sediment');
      if (json) { console.log(JSON.stringify(shown, null, 2)); return; }
      if (shown.length === 0) { console.log('没有符合条件的条目。'); return; }
      for (const it of shown) {
        console.log(`${it.id}  [${LANGUAGE_KIND_LABELS[it.kind] ?? it.kind}·${STAGE_LABELS[it.stage] ?? it.stage}] ${it.muted ? '【已停用】' : ''}“${it.content}”`);
        console.log(`   强度 ${it.strength}（折算 ${it.effectiveStrength}）｜来路 ${it.source || '—'}${it.origin === 'coined' ? '（自创加权）' : ''}｜情绪 ${it.emotions && it.emotions.length ? it.emotions.join('、') : '—'}｜场合 ${it.situation || (it.scenes || []).join('、') || '—'}｜用过 ${it.useCount || 0} 次${it.lastUsedAt ? '（最近 ' + localLocal(it.lastUsedAt) + '）' : ''}`);
        if (it.variants && it.variants.length) console.log(`   变体：${it.variants.join(' ／ ')}`);
        if (it.leadIn) console.log(`   起头：${it.leadIn}`);
        if (it.restUntil && Date.parse(it.restUntil) > now) console.log(`   休息中到：${localLocal(it.restUntil)}`);
        const ev = it.evidence || {};
        if ((ev.worked || 0) + (ev.backfired || 0) + (ev.awkward || 0) + (ev.neutral || 0) > 0) console.log(`   回响：管用 ${ev.worked || 0}、碰壁 ${ev.backfired || 0}、别扭 ${ev.awkward || 0}、一般 ${ev.neutral || 0}`);
      }
      return;
    }
    if (cmd === 'preview') {
      const names = argOf('--emotion').split(/[,，]/).map(s => s.trim()).filter(Boolean);
      const snap = { activeEmotions: names.map(name => ({ name, value: 0.3 })) };
      const text = argOf('--text');
      // 预演只在临时副本上渲染，不改数据目录里的状态。
      engine.state.turnSeq = Math.max(1, engine.state.turnSeq || 1);
      if (text) engine.state.context = { chatId: 'preview', text, at: engine.now() };
      const out = engine.renderPrompt(snap, { chatId: 'preview' });
      console.log(out === '' ? '（不会注入任何表达提示：库空或没有能对上的条目）' : out);
      return;
    }
    if (cmd === 'audit') {
      const now = Date.now();
      const rows = engine.state.items.map(it => ({
        id: it.id, kind: it.kind, content: it.content, stage: it.stage, muted: !!it.muted, source: it.source, origin: it.origin,
        strength: it.strength, effectiveStrength: Math.round(engine.effectiveStrength(it, now) * 1000) / 1000,
        evidence: it.evidence, lastFeedbackAt: it.lastFeedbackAt, lastUsedAt: it.lastUsedAt, useCount: it.useCount || 0,
        variants: it.variants || [], leadIn: it.leadIn || '', restUntil: it.restUntil || null,
      }));
      if (json) { console.log(JSON.stringify({ stats: engine.stats(), rows, feedbackLog: engine.state.feedbackLog.slice(-50), usageLog: engine.state.usageLog.slice(-50), heard: engine.state.heard }, null, 2)); return; }
      console.log('用语本审计：');
      console.log(`共 ${rows.length} 条；${rows.filter(r => r.muted).length} 条已停用。`);
      for (const r of rows) console.log(`  ${r.id} ${r.kind}/${r.stage} 强度 ${r.strength}→${r.effectiveStrength} 用过 ${r.useCount} ${r.muted ? '【停用】' : ''}“${r.content.slice(0, 40)}”`);
      if (engine.state.heard.length) {
        console.log('听过区：');
        for (const h of engine.state.heard) console.log(`  ${h.id} [${h.confidence}] ${h.status} 独立用户 ${h.distinctUsers}/来源 ${h.sourceCount} “${h.content.slice(0, 40)}”`);
      }
      if (engine.state.feedbackLog.length) {
        console.log('最近回响：');
        for (const f of engine.state.feedbackLog.slice(-10)) console.log(`  ${f.at} ${f.result}${f.note ? '：' + f.note : ''} → ${f.matched && f.matched.length ? f.matched.join('、') : '（没有对上已有条目，只留了回响日志）'}`);
      }
      return;
    }
    if (cmd === 'metrics') {
      const m = engine.metrics();
      console.log(JSON.stringify(m, null, 2));
      return;
    }
    if (cmd === 'heard') {
      const list = engine.state.heard;
      if (json) { console.log(JSON.stringify(list, null, 2)); return; }
      if (list.length === 0) { console.log('听过区还是空的。'); return; }
      for (const h of list) {
        console.log(`${h.id} [${h.confidence}] ${h.status === 'heard' ? '还听着' : h.status === 'promoted' ? '已转新芽' : h.status} “${h.content}” 独立用户 ${h.distinctUsers}/来源 ${h.sourceCount}`);
        if (h.meaning) console.log(`   意思：${h.meaning}`);
        if (h.preTone || (h.preScenes && h.preScenes.length)) console.log(`   预标签：${h.preTone || ''}${h.preScenes && h.preScenes.length ? '｜场合 ' + h.preScenes.join('、') : ''}`);
        if (h.preCaution) console.log(`   慎用：${h.preCaution}`);
      }
      return;
    }
    if (cmd === 'daily-brief') {
      const date = argOf('--date') || localDateOf();
      const now = Date.now();
      const m = engine.metrics(now);
      // 当天发出去的话（来自经历账的 expression.sent；只读，截断）
      let sent = [];
      try {
        if (fs.existsSync(LEDGER)) {
          const lines = fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean);
          for (const line of lines.slice(-1200)) {
            let o; try { o = JSON.parse(line); } catch { continue; }
            if (o.type !== 'expression.sent') continue;
            const d = localDateOf(o.at);
            if (d !== date) continue;
            if (o.notice === true) continue;
            const text = String(o.text || '').replace(/\s+/g, ' ').trim();
            if (!text || /^(?:⚠️|⏳|✔|🫧|⏹|✅|❌)/u.test(text)) continue;
            sent.push({ at: o.localTime || localLocal(o.at), text: text.length > 180 ? text.slice(0, 180) + '…' : text, messageId: o.messageId });
          }
        }
      } catch (e) { console.log('（读经历账失败：' + e.message + '）'); }
      // 当天回响/用过
      const fbToday = engine.state.feedbackLog.filter(f => localDateOf(f.at) === date);
      const useToday = engine.state.usageLog.filter(u => localDateOf(u.at) === date);
      const items = engine.state.items;
      const sproutNow = items.filter(it => it.stage === 'sprout');
      const dormant = items.filter(it => it.stage === 'dormant');
      const active = items.filter(it => !it.muted && (it.stage === 'common' || it.stage === 'sprout'));
      console.log(`# 用语本每日收字材料 · ${date}`);
      console.log(`\n## 指标速览`);
      console.log(`条目：总 ${m.total}，活跃 ${m.active}（新芽 ${m.byStage.sprout} / 常用 ${m.byStage.common}），沉淀 ${m.byStage.sediment}，休眠 ${m.byStage.dormant}，停用 ${m.byStage.muted}；听过区 ${m.heard.total}（已转新芽 ${m.heard.promoted}）`);
      console.log(`用过：累计 ${m.usage.usesTotal} 次；用过的活跃条目 ${m.usage.usedEver}/${m.active}（覆盖 ${Math.round(m.usage.usageCoverageAll * 100)}%，近7天 ${Math.round(m.usage.usageCoverage7d * 100)}%）；休息中 ${m.usage.restNow}`);
      console.log(`新芽：当前 ${m.sprout.current}，累计首次用上 ${m.sprout.usedTotal}（24h 内 ${m.sprout.usedWithin24h}，48h 内 ${m.sprout.usedWithin48h}，中位 ${m.sprout.medianFirstUseHours ?? '—'} 小时）`);
      console.log(`今日名额：每日收字新增已用 ${m.daily.newCount}/5；处置（记回响时带 route=daily 才计入）${m.daily.disposeCount}/3`);
      console.log(`\n## 今天说出去的话（${sent.length} 条，最新在后；编号是该消息 id）`);
      for (const s of sent.slice(-40)) console.log(`- [${s.messageId}] ${s.at} ${s.text}`);
      if (sent.length === 0) console.log('（今天还没有发出去的话）');
      console.log(`\n## 今天的回响（${fbToday.length} 条）`);
      for (const f of fbToday) console.log(`- ${localLocal(f.at)} ${f.result}${f.note ? '：' + f.note : ''} → ${(f.matched || []).join('、') || '无条目'}`);
      if (fbToday.length === 0) console.log('（今天没有记回响）');
      console.log(`\n## 今天的自动说后账（${useToday.length} 条）`);
      for (const u of useToday.slice(-20)) console.log(`- ${localLocal(u.at)} [${u.messageId}] → ${(u.matched || []).join('、')}`);
      if (useToday.length === 0) console.log('（今天没有自动记到用过）');
      console.log(`\n## 当前新芽（${sproutNow.length} 条；合适机会要主动出场，不要硬塞）`);
      for (const it of sproutNow) console.log(`- ${it.id} “${it.content}”｜场合 ${it.situation || '—'}｜起头 ${it.leadIn || '—'}｜剩余机会 ${it.trialsLeft}｜截止 ${it.trialDeadline ? localLocal(it.trialDeadline) : '—'}`);
      if (sproutNow.length === 0) console.log('（没有新芽；可从听过区转一条，或自己造一句）');
      console.log(`\n## 休眠里还活着的旧条目（${dormant.length} 条，可考虑恢复/改写；只看前 12 条）`);
      for (const it of dormant.slice(0, 12)) console.log(`- ${it.id} [${it.kind}] ${it.dormantAt ? '休眠于 ' + localLocal(it.dormantAt) : '休眠中'} “${it.content.slice(0, 50)}”`);
      if (dormant.length === 0) console.log('（没有休眠条目）');
      console.log(`\n## 听过区里还听着、没贴预标签/存疑的（最多列 10 条）`);
      const heard = engine.state.heard.filter(h => h.status === 'heard');
      for (const h of heard.slice(-10)) console.log(`- ${h.id} [${h.confidence}] “${h.content}” 独立用户 ${h.distinctUsers}/来源 ${h.sourceCount}`);
      if (heard.length === 0) console.log('（听过区空）');
      console.log(`\n## 当前常用条目（供挑一句做处置；只列 id/content/使用/回响）`);
      for (const it of active.filter(x => x.stage === 'common').slice(0, 40)) console.log(`- ${it.id} “${it.content.slice(0, 42)}” 用过 ${it.useCount || 0}｜管用 ${it.evidence?.worked || 0}｜碰壁 ${it.evidence?.backfired || 0}｜别扭 ${it.evidence?.awkward || 0}`);
      return;
    }
    usage();
    process.exitCode = 2;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})().catch((error) => { console.error('language tool failed:', error?.message ?? error); process.exit(1); });
