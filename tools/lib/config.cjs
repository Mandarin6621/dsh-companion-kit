'use strict';

/**
 * tools/ 下脚本共用的配置读取器。
 *
 * 优先级：
 *   1. 命令行 --config <file> / --config=<file>
 *   2. 环境变量 COMPANION_TOOLS_CONFIG
 *   3. tools/config.json（若存在；该文件被 .gitignore 忽略）
 *   4. 内置默认值
 *
 * 单个配置项也可以用环境变量覆盖（详见 tools/README.md）。
 * 配置里的相对路径以仓库根目录（tools/ 的上一级）为基准。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TOOLS_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.dirname(TOOLS_DIR);
const DEFAULT_TZ = 'Asia/Shanghai';

function takeConfigOption(argv) {
  const rest = [];
  let file = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config') {
      if (i + 1 >= argv.length) throw new Error('--config 需要一个文件路径');
      file = argv[++i];
    } else if (arg.startsWith('--config=')) {
      file = arg.slice('--config='.length);
    } else {
      rest.push(arg);
    }
  }
  return { rest, file };
}

function env(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : '';
}

function expandHome(value) {
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function resolvePath(value, base = ROOT_DIR) {
  return path.resolve(base, expandHome(value));
}

function pick(envValue, configValue, fallback) {
  if (envValue) return envValue;
  if (typeof configValue === 'string' && configValue.trim() !== '') return configValue.trim();
  return fallback;
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function loadConfig(argv = process.argv.slice(2)) {
  const { rest, file } = takeConfigOption(argv);
  const explicitFile = file || env('COMPANION_TOOLS_CONFIG');
  let configFile = explicitFile ? path.resolve(process.cwd(), explicitFile) : path.join(TOOLS_DIR, 'config.json');
  let raw = {};
  if (fs.existsSync(configFile)) {
    let text;
    try {
      text = fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '');
    } catch (error) {
      throw new Error('读取配置文件失败：' + configFile + '（' + (error && error.message ? error.message : error) + '）');
    }
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Error('配置文件不是合法 JSON：' + configFile + '（' + error.message + '）');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('配置文件顶层必须是对象：' + configFile);
  } else if (explicitFile) {
    throw new Error('配置文件不存在：' + configFile);
  } else {
    configFile = '';
  }

  const pathsCfg = asObject(raw.paths);
  const dataDirRaw = pick(env('COMPANION_DATA_DIR'), raw.dataDir, path.join(ROOT_DIR, 'data'));
  const dataDir = resolvePath(dataDirRaw);

  const pickPath = (envName, key, fallback) => {
    const value = pick(env(envName), pathsCfg[key], '');
    return value ? resolvePath(value) : fallback;
  };

  const paths = {
    emotionState: pickPath('COMPANION_EMOTION_STATE', 'emotionState', path.join(dataDir, 'emotion', 'v3', 'state.json')),
    emotionHistory: pickPath('COMPANION_EMOTION_HISTORY', 'emotionHistory', path.join(dataDir, 'emotion', 'v3', 'history.jsonl')),
    bodyDir: pickPath('COMPANION_BODY_DIR', 'bodyDir', path.join(dataDir, 'body')),
    // 用语本（phrasing）沿用插件层的数据目录名 language/，可用配置覆盖。
    phrasingDir: pickPath('COMPANION_PHRASING_DIR', 'phrasingDir', path.join(dataDir, 'language')),
    urgeDir: pickPath('COMPANION_URGE_DIR', 'urgeDir', path.join(dataDir, 'emotion', 'urge')),
    ledgerFile: pickPath('COMPANION_LEDGER_FILE', 'ledgerFile', path.join(dataDir, 'experience', 'ledger.jsonl')),
    heartbeatFile: pickPath('COMPANION_HEARTBEAT_FILE', 'heartbeatFile', path.join(dataDir, 'heartbeat', 'history.jsonl')),
    diaryDir: pickPath('COMPANION_DIARY_DIR', 'diaryDir', path.join(dataDir, 'diary')),
    memoryVaultDir: pickPath('COMPANION_MEMORY_VAULT_DIR', 'memoryVaultDir', path.join(dataDir, 'memory-vault')),
    logsDir: pickPath('COMPANION_LOGS_DIR', 'logsDir', path.join(dataDir, 'logs')),
    selfcheckDir: pickPath('COMPANION_SELFCHECK_DIR', 'selfcheckDir', path.join(dataDir, 'selfcheck')),
    sessionMemoryDir: pickPath('COMPANION_SESSION_MEMORY_DIR', 'sessionMemoryDir', path.join(dataDir, 'session-memory')),
  };

  // DSH 会话存档目录（session-memory / cost-scan 的输入）。
  // 默认放在 dataDir 下的相对目录，不指向任何本机真实数据目录；请按需显式配置。
  const archiveRaw = env('COMPANION_SESSION_ARCHIVE_DIR') || env('DSH_SESSION_ARCHIVE_DIR') || pick('', raw.sessionArchiveDir, '');
  paths.sessionArchiveDir = archiveRaw ? resolvePath(archiveRaw) : path.join(dataDir, 'dsh-sessions');

  const pluginRaw = pick(env('COMPANION_PLUGIN_DIR'), raw.pluginDir, '');
  const pluginDir = pluginRaw ? resolvePath(pluginRaw) : '';

  const timezone = pick(env('COMPANION_TZ'), raw.timezone, DEFAULT_TZ);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
  } catch {
    throw new Error('无效的时区设置：' + timezone + '（检查 timezone 或 COMPANION_TZ）');
  }

  const sessionPrefix = env('COMPANION_SESSION_PREFIX') || (typeof raw.sessionPrefix === 'string' ? raw.sessionPrefix : '');
  const costScanRaw = pick(env('COMPANION_COST_SCAN'), raw.costScanScript, '');
  const costScanScript = costScanRaw ? resolvePath(costScanRaw) : path.join(TOOLS_DIR, 'cost-scan.cjs');

  const bridgeRaw = asObject(raw.bridgeLogs);
  const defaultLogFiles = ['autostart.err.log', 'autostart.out.log', 'autostart.log', 'restart.log'];
  const bridgeLogs = {
    files: Array.isArray(bridgeRaw.files) && bridgeRaw.files.length > 0 ? bridgeRaw.files.map(String) : defaultLogFiles,
    errorFile: typeof bridgeRaw.errorFile === 'string' && bridgeRaw.errorFile.trim() !== '' ? bridgeRaw.errorFile.trim() : 'autostart.err.log',
    activityFile: typeof bridgeRaw.activityFile === 'string' && bridgeRaw.activityFile.trim() !== '' ? bridgeRaw.activityFile.trim() : 'autostart.log',
  };

  return {
    args: rest,
    raw,
    configFile,
    toolsDir: TOOLS_DIR,
    rootDir: ROOT_DIR,
    dataDir,
    pluginDir,
    timezone,
    paths,
    sessionPrefix,
    costScanScript,
    bridgeLogs,
  };
}

module.exports = { loadConfig, TOOLS_DIR, ROOT_DIR };
