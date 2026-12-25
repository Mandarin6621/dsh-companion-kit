#!/usr/bin/env node
/**
 * 查看当前情绪状态（只读）。
 * 用法：
 *   node emotion.cjs [--json] [--values [--all]]
 *   node emotion.cjs --digest [YYYY-MM-DD] [--json]
 *   node emotion.cjs --audit [--days N | --date YYYY-MM-DD] [--json]   （对账/同权审计/需求/调节统计，只读不改任何值）
 * 数据源：<dataDir>/emotion/v3/state.json 与 history.jsonl（可用配置覆盖）。
 * 依赖：插件层 emotion.js 的导出（EmotionEngine、EMOTION_ATOMS 等）。
 */
const fs = require('node:fs');
const { loadConfig } = require('./lib/config.cjs');
const { loadPluginModules } = require('./lib/plugin.cjs');
const { localDate, localTime, addDays } = require('./lib/time.cjs');

function usage() {
  console.log([
    '情绪状态查看工具（只读）',
    '用法：',
    '  node emotion.cjs [--json] [--values [--all]]',
    '  node emotion.cjs --digest [YYYY-MM-DD] [--json]',
    '  node emotion.cjs --audit [--days N | --date YYYY-MM-DD] [--json]',
    '  node emotion.cjs --help',
    '配置：COMPANION_DATA_DIR、COMPANION_PLUGIN_DIR，或 tools/config.json / --config <file>。',
  ].join('\n'));
}

(async () => {
  const rawArgs = process.argv.slice(2);
  if (rawArgs.includes('--help') || rawArgs.includes('-h') || rawArgs[0] === 'help') { usage(); return; }

  const cfg = loadConfig();
  const TZ = cfg.timezone;
  const args = cfg.args;
  const json = args.includes('--json');

  const { modules } = await loadPluginModules(cfg, ['emotion.js']);
  const mod = modules.emotion;
  const { EmotionEngine, EMOTION_ATOMS, EMOTION_BY_KEY, BASE_HALF_LIFE_HOURS, DISPLAY_THRESHOLD, RELATION_NAMES, NEED_NAMES } = mod;
  const file = cfg.paths.emotionState;
  const historyFile = cfg.paths.emotionHistory;
  const engine = new EmotionEngine({ file, historyFile });
  const now = Date.now();
  const snap = engine.snapshot(now);

  // ---------------------------------------------------------------- --audit
  if (args.includes('--audit')) {
    const readRecords = () => {
      try {
        return fs.readFileSync(historyFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
      } catch { return []; }
    };
    const records = readRecords();
    const today = localDate(now, TZ);
    const dateArgIdx = args.indexOf('--date');
    const singleDate = dateArgIdx >= 0 ? args[dateArgIdx + 1] : null;
    const daysIdx = args.indexOf('--days');
    const days = daysIdx >= 0 ? Math.max(1, Number(args[daysIdx + 1]) || 7) : 7;
    let dates = [];
    if (singleDate && /^\d{4}-\d{2}-\d{2}$/.test(singleDate)) dates = [singleDate];
    else for (let i = days - 1; i >= 0; i--) dates.push(addDays(today, -i));
    const dateSet = new Set(dates);
    const scoped = records.filter(r => { const ms = Date.parse(r.at); return Number.isFinite(ms) && dateSet.has(localDate(ms, TZ)); });

    // 1) 自动观察 vs 自评对账（按天）
    const recon = [];
    for (const date of dates) {
      const dayRecs = scoped.filter(r => localDate(Date.parse(r.at), TZ) === date);
      const auto = new Map(); // name -> { count, causes:Set }
      const feels = []; // { time, names, label, why }
      for (const r of dayRecs) {
        if (r.type === 'observe') {
          const applied = r.applied && typeof r.applied === 'object' ? r.applied : {};
          for (const key of Object.keys(applied)) {
            if (!applied[key]) continue;
            const atom = EMOTION_BY_KEY[key];
            if (!atom) continue;
            const cur = auto.get(atom.name) ?? { count: 0, causes: new Set() };
            cur.count += 1;
            for (const e of Array.isArray(r.events) ? r.events : []) if (e && e.cause) cur.causes.add(String(e.cause));
            auto.set(atom.name, cur);
          }
        } else if (r.type === 'feel') {
          const names = Array.isArray(r.feelings) ? r.feelings.map(f => f.name) : [];
          feels.push({ time: localTime(Date.parse(r.at), TZ), names, label: r.compound || names.join('、'), why: r.why || '' });
        }
      }
      const feelNames = new Set();
      for (const f of feels) for (const n of f.names) feelNames.add(n);
      const autoOnly = [...auto.keys()].filter(n => !feelNames.has(n)).map(n => ({ name: n, count: auto.get(n).count, causes: [...auto.get(n).causes].slice(0, 3) }));
      const feelOnly = [...feelNames].filter(n => !auto.has(n));
      const both = [...feelNames].filter(n => auto.has(n));
      recon.push({ date, autoEvents: [...auto.entries()].map(([name, v]) => ({ name, count: v.count })), feels, autoOnly, feelOnly, both });
    }
    // 2) 同权审计（期间内）
    const audit = [];
    for (const atom of EMOTION_ATOMS) {
      const row = { key: atom.key, name: atom.name, valence: atom.valence, value: snap.values[atom.key] ?? 0, slow: snap.slowValues?.[atom.key] ?? 0, sensitivity: snap.sensitivity?.[atom.key] ?? 1, autoHits: 0, autoSensUp: 0, autoSensDown: 0, autoSensDelta: 0, feelCount: 0, feelIntensitySum: 0, feelSensUp: 0, feelSensDown: 0, feelSensDelta: 0 };
      for (const r of scoped) {
        if (r.type === 'observe') {
          if (r.applied && r.applied[atom.key]) row.autoHits += 1;
          for (const c of Array.isArray(r.sensitivityChanges) ? r.sensitivityChanges : []) {
            if (c.atom !== atom.key) continue;
            const d = Number(c.to) - Number(c.from);
            if (d > 0) row.autoSensUp += 1; else if (d < 0) row.autoSensDown += 1;
            row.autoSensDelta += d;
          }
        } else if (r.type === 'feel') {
          for (const f of Array.isArray(r.feelings) ? r.feelings : []) {
            if (f.name === atom.name) { row.feelCount += 1; row.feelIntensitySum += Number(f.intensity) || 0; }
          }
          for (const c of Array.isArray(r.sensitivityChanges) ? r.sensitivityChanges : []) {
            if (c.atom !== atom.key) continue;
            const d = Number(c.to) - Number(c.from);
            if (d > 0) row.feelSensUp += 1; else if (d < 0) row.feelSensDown += 1;
            row.feelSensDelta += d;
          }
        }
      }
      row.suspiciousNeverSelfReported = row.autoHits >= 3 && row.feelCount === 0;
      audit.push(row);
    }
    const byValence = (v) => audit.filter(r => r.valence === v);
    // 3) 需求统计 & 调节办法统计
    const needStats = Object.fromEntries(NEED_NAMES.map(n => [n, { satisfied: 0, blocked: 0 }]));
    const regulation = {}; // way -> {count, sumEffect}
    let feelWithReg = 0;
    for (const r of scoped) {
      if (r.type !== 'feel') continue;
      for (const n of Array.isArray(r.needs) ? r.needs : []) {
        if (!needStats[n.name]) continue;
        if (n.effect === '被满足') needStats[n.name].satisfied += 1; else needStats[n.name].blocked += 1;
      }
      if (Array.isArray(r.regulationWays) && r.regulationWays.length > 0) {
        if (Number.isFinite(r.regulationEffect)) feelWithReg += 1;
        for (const w of r.regulationWays) {
          const cur = regulation[w] ?? { count: 0, sumEffect: 0, nEffect: 0 };
          cur.count += 1;
          if (Number.isFinite(r.regulationEffect)) { cur.sumEffect += Number(r.regulationEffect); cur.nEffect += 1; }
          regulation[w] = cur;
        }
      }
    }
    const result = { range: { dates: [dates[0], dates[dates.length - 1]] }, recon, audit, byValence: { positive: byValence('positive'), negative: byValence('negative'), mixed: byValence('mixed') }, needStats, regulation, relation: snap.relation, relationWords: snap.relationWords, slowEmotions: snap.slowEmotions };
    if (json) { console.log(JSON.stringify(result, null, 2)); return; }
    console.log(`情绪对账与同权审计（${dates[0]} 至 ${dates[dates.length - 1]}，共 ${scoped.length} 条记录）`);
    console.log('说明：只报告、不拿自动值改自评；不强行拉平真实经历造成的差异。');
    console.log('\n一、自动观察 vs 自评对账');
    for (const d of recon) {
      if (d.autoEvents.length === 0 && d.feels.length === 0) { console.log(`  ${d.date}：没有情绪记录。`); continue; }
      console.log(`  ${d.date}`);
      console.log(`    自动规则触发：${d.autoEvents.length ? d.autoEvents.map(e => e.name + '×' + e.count).join('、') : '（无）'}`);
      console.log(`    自评：${d.feels.length ? d.feels.map(f => `${f.time}「${f.label}」（${f.names.join('、')}）`).join('；') : '（无）'}`);
      if (d.autoOnly.length) console.log(`    仅自动观察、自评未提：${d.autoOnly.map(a => `${a.name}×${a.count}${a.causes.length ? '（' + a.causes.join('；') + '）' : ''}`).join('；')}`);
      if (d.feelOnly.length) console.log(`    仅自评、自动未观察到：${d.feelOnly.join('、')}`);
      if (d.both.length) console.log(`    两边都对上：${d.both.join('、')}`);
    }
    console.log('\n二、同权审计（期间内；按正/负/混合分组，不搞高低排名）');
    const fmtRow = (r) => `  ${r.name.padEnd(4, '　')} 现值 ${r.value.toFixed(2)}｜慢层 ${r.slow.toFixed(2)}｜敏感度 ${r.sensitivity.toFixed(2)}｜自动亮 ${r.autoHits} 次(敏感度↑${r.autoSensUp}/↓${r.autoSensDown}，净${r.autoSensDelta >= 0 ? '+' : ''}${r.autoSensDelta.toFixed(2)})｜自评 ${r.feelCount} 次(总强度 ${r.feelIntensitySum.toFixed(1)}，敏感度↑${r.feelSensUp}/↓${r.feelSensDown})${r.suspiciousNeverSelfReported ? '  ⚠长期被自动触发却从没被自评认可，提醒核对' : ''}`;
    for (const [label, list] of [['正向', result.byValence.positive], ['负向', result.byValence.negative], ['混合', result.byValence.mixed]]) {
      const touched = list.filter(r => r.value > 0.0005 || r.autoHits > 0 || r.feelCount > 0 || r.sensitivity !== 1);
      console.log(`  [${label}] ${list.length} 颗；期间有过动静/在值的：`);
      if (touched.length === 0) console.log('    （都还平静）');
      for (const r of touched) console.log(fmtRow(r));
    }
    console.log('\n三、需求（只统计自评时认真填写的；不是打分，是线索）');
    for (const n of NEED_NAMES) {
      const s = needStats[n];
      if (s.satisfied + s.blocked > 0) console.log(`  ${n}：被满足 ${s.satisfied} 次、被挡/受损 ${s.blocked} 次`);
    }
    if (!Object.values(needStats).some(s => s.satisfied + s.blocked > 0)) console.log('  （期间还没填过需求标签）');
    console.log('\n四、调节办法（只作参考，不自动套用）');
    const regKeys = Object.keys(regulation);
    if (regKeys.length === 0) console.log('  （期间还没记过缓过来的办法）');
    else for (const w of regKeys) { const cur = regulation[w]; console.log(`  ${w}：记过 ${cur.count} 次${cur.nEffect > 0 ? `，平均管用程度 ${(cur.sumEffect / cur.nEffect).toFixed(2)}（${cur.nEffect} 次带评分）` : ''}`); }
    console.log('\n五、关系慢变量（初值 0.5；只由自评需求变动）');
    for (const k of Object.keys(RELATION_NAMES)) console.log(`  ${RELATION_NAMES[k]}：${(snap.relation?.[k] ?? 0.5).toFixed(3)}${Math.abs((snap.relation?.[k] ?? 0.5) - 0.5) > 0.08 ? '（已明显偏离中性）' : ''}`);
    return;
  }

  // ---------------------------------------------------------------- --digest
  const digestIdx = args.indexOf('--digest');
  if (digestIdx >= 0) {
    const dateArg = args.find((a, i) => i !== digestIdx && /^\d{4}-\d{2}-\d{2}$/.test(a));
    const d = engine.dailyDigest(dateArg);
    if (json) { console.log(JSON.stringify(d, null, 2)); return; }
    console.log(`情绪轨迹（${d.date}，共 ${d.count} 条记录）`);
    console.log(d.lines.length > 0 ? d.lines.join('\n') : '（当天还没有情绪记录）');
    console.log(`此刻：${snap.tone}；冒头：${snap.active.length > 0 ? snap.active.join('、') : '（平静）'}`);
    return;
  }
  if (json) {
    console.log(JSON.stringify({ now: new Date(now).toISOString(), ...snap }, null, 2));
    return;
  }
  const local = new Date(now).toLocaleString('zh-CN', { timeZone: TZ, hour12: false });
  console.log(`此刻的情绪（${local}）`);
  console.log(`此刻：${snap.tone}`);
  if (snap.activeEmotions.length === 0) {
    console.log(`冒头：没有超过 ${DISPLAY_THRESHOLD} 的情绪，很平静`);
  }
  else {
    console.log('冒头（正负都照实列）：');
    for (const e of snap.activeEmotions) console.log(`  ${e.name}  ${e.valueLabel} ${e.intensityLabel} · ${e.urge}`);
  }
  if (snap.compounds.length > 0) console.log(`混在一起：${snap.compounds.join('、')}`);
  if (snap.recent.length > 0) {
    console.log('近因：');
    for (const r of snap.recent) console.log('  - ' + r.text);
  }
  if (snap.meta) console.log(`元情绪：${snap.meta.text}`);
  if (snap.urge) console.log(`此刻最想：${snap.urge.text}`);
  if (Array.isArray(snap.slowEmotions) && snap.slowEmotions.length > 0) console.log(`慢层回声（${snap.slowEmotions.map(e => e.name + '·' + e.intensityLabel).join('、')}）`);
  if (Array.isArray(snap.relationWords) && snap.relationWords.length > 0) console.log(`相处底子：${snap.relationWords.join('、')}`);
  if (args.includes('--values')) {
    const bar = n => '█'.repeat(Math.round(n * 10)).padEnd(10, '·');
    console.log(`全部情绪原子（基础半衰期 ${BASE_HALF_LIFE_HOURS}h，正负同一套参数；慢层 48h、流入 25%）：`);
    for (const atom of EMOTION_ATOMS) {
      const val = snap.values[atom.key] ?? 0;
      const slow = snap.slowValues?.[atom.key] ?? 0;
      if (val < 0.0005 && slow < 0.0005 && !args.includes('--all')) continue;
      console.log(`  ${atom.name.padEnd(4, '　')} ${bar(val)} ${val.toFixed(2)} · 慢层 ${slow.toFixed(2)} · ${atom.valence}`);
    }
    console.log('关系慢变量：' + Object.keys(RELATION_NAMES).map(k => `${RELATION_NAMES[k]} ${(snap.relation?.[k] ?? 0.5).toFixed(3)}`).join('、'));
  }
})().catch(error => { console.error('emotion status failed:', error?.message ?? error); process.exit(1); });
