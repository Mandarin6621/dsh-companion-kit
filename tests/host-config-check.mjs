// 配置冒烟：不安装 DSH，只用桩模块顶替宿主依赖，真实 import 插件入口 lib/index.js，
// 检查 Config 能构造、陪伴层关键开关都有默认值。只在内存里跑，不写文件、不联网。
// 用法：node tests/host-config-check.mjs
// 说明：用到 node:module 的 registerHooks（Node.js 22.15+；24 实测）。
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 只替身宿主依赖（与 DSH 安装无关），不是完整实现，只够让入口模块和 Config 被载入。
const schemastery = [
  'function make(kind, spec) {',
  '  const s = function (value) { return s.resolve(value); };',
  '  s.kind = kind; s.spec = spec; s.hasDefault = false; s.def = undefined;',
  '  s.default = (v) => { s.def = v; s.hasDefault = true; return s; };',
  '  s.description = () => s; s.role = () => s; s.deprecated = () => s; s.min = () => s; s.max = () => s; s.required = () => s;',
  '  s.resolve = (value) => {',
  '    if (value === undefined || value === null) {',
  "      if (kind === 'object') return s.resolve(s.hasDefault ? s.def : {});",
  "      if (s.hasDefault) return (s.def && typeof s.def === 'object') ? JSON.parse(JSON.stringify(s.def)) : s.def;",
  "      if (kind === 'array') return [];",
  '      return undefined;',
  '    }',
  "    if (kind === 'object') { const out = {}; for (const k of Object.keys(spec)) { const v = spec[k].resolve(value[k]); if (v !== undefined) out[k] = v; } return out; }",
  "    if (kind === 'array') return Array.isArray(value) ? value.map(v => spec.resolve(v)) : value;",
  "    if (kind === 'union') return value;",
  "    if (kind === 'const') return spec;",
  '    return value;',
  '  };',
  '  return s;',
  '}',
  'const z = {',
  "  string: () => make('string'), number: () => make('number'), boolean: () => make('boolean'),",
  "  array: (item) => make('array', item), object: (shape) => make('object', shape),",
  "  union: (members) => make('union', members), const: (value) => make('const', value),",
  '};',
  'export default z;',
].join('\n');

const stubs = {
  '@deepseek-ai/schemastery': schemastery,
  '@deepseek-ai/dsh-tools': 'export const defineTool = (x) => x;',
  '@deepseek-ai/dsh-llm': 'export const createUserMessage = (x) => x;',
  '@deepseek-ai/dsh-session': 'export const SessionId = (x) => String(x);',
  '@deepseek-ai/dsh-agent': 'export const installModelSelection = () => {};',
  '@deepseek-ai/cordis': 'export class Context {}',
  '@deepseek-ai/dsh-typert-protocol': 'export const x = 1;',
  'ws': 'export default class WebSocketStub {}\nexport class WebSocketServer {}\nexport const WebSocket = WebSocketStub;',
  '@napi-rs/canvas': "export const createCanvas = () => ({}); export const loadImage = async () => ({}); export const GlobalFonts = { registerFromPath() {} };",
  'silk-wasm': 'export const decode = async () => ({ data: new Uint8Array() });',
  'gifuct-js': 'export const parseGIF = () => ({}); export const decompressFrames = () => [];',
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.prototype.hasOwnProperty.call(stubs, specifier)) return { url: 'stub:' + encodeURIComponent(specifier), shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('stub:')) {
      const name = decodeURIComponent(url.slice(5));
      return { format: 'module', source: stubs[name], shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

let failed = 0;
function check(name, ok, detail = '') {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) failed++;
}

const indexPath = pathToFileURL(path.join(ROOT, 'plugin', 'dsh-onebot-qq', 'lib', 'index.js')).href;
try {
  const m = await import(indexPath);
  check('插件入口 lib/index.js 可在宿主桩下导入', true, 'exports=' + Object.keys(m).length);
  check('导出 Config / name / inject', Boolean(m.Config && m.name && m.inject), 'name=' + m.name);
  const defaults = {};
  for (const k of Object.keys(m.Config.spec)) {
    try { defaults[k] = m.Config.spec[k].resolve(undefined); } catch { /* 由下面的字段检查兜底 */ }
  }
  const expected = {
    contextAutoResetEnabled: true,
    contextAutoResetMaxTokens: 350000,
    contextAutoResetMaxTurns: 100,
    contextAutoResetMaxAgeMs: 14400000,
    resetNoticeEnabled: false,
    emotionEnabled: true,
    slowLayerEnabled: true,
    relationLayerEnabled: true,
    emotionUrgeEnabled: true,
    gateEnabled: true,
    languageEnabled: true,
    ledgerEnabled: true,
    memoryBoxEnabled: true,
    thoughtBookEnabled: true,
    lookoutEnabled: true,
    heartbeatLedgerEnabled: true,
    dndHardGateEnabled: true,
    bodyEnabled: true,
    bodyCouplingEnabled: true,
    bodyShadowEnabled: true,
  };
  for (const [k, v] of Object.entries(expected)) {
    check('Config 默认值 ' + k + ' = ' + JSON.stringify(v), defaults[k] === v, '实际=' + JSON.stringify(defaults[k]));
  }
  check('Config 有 workspacePath 字段', Object.prototype.hasOwnProperty.call(defaults, 'workspacePath'));
  check('Config 字段总数 ≥ 20', Object.keys(defaults).length >= 20, 'total=' + Object.keys(defaults).length);
  check('通知文案嵌套字段 notices.steerAccepted 默认开启', defaults.notices?.steerAccepted === true, '实际=' + JSON.stringify(defaults.notices?.steerAccepted));
  check('groupPolicy 默认值存在', typeof defaults.groupPolicy === 'string', String(defaults.groupPolicy));
  check('dmPolicy 默认值存在', typeof defaults.dmPolicy === 'string', String(defaults.dmPolicy));
} catch (e) {
  check('插件入口 lib/index.js 可在宿主桩下导入', false, String(e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e));
}

console.log(`\nHOST CONFIG CHECK SUMMARY: ${failed ? 'FAILED ' + failed : 'ALL PASSED'}`);
if (failed) process.exitCode = 1;
