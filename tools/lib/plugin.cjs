'use strict';

/**
 * 插件层模块定位与加载。
 *
 * 这些 CLI 只调用插件层导出的函数/类，不复制插件层实现。
 * 可用 COMPANION_PLUGIN_DIR 或 tools/config.json 的 pluginDir 指定目录：
 * 可以指向包含 emotion.js 等模块的 lib/ 目录，也可以指向带 lib/ 的包根目录。
 *
 * 未显式配置时，自动从当前目录、tools/、仓库根目录逐级向上查找：
 *   <dir>/node_modules/dsh-onebot-qq/lib
 *   <dir>/plugin/lib
 *   <dir>/plugin/dsh-onebot-qq/lib
 *   <dir>/plugin/<任意子目录>/lib
 *   <dir>/plugin
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const TOOLS_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.dirname(TOOLS_DIR);

function expandPluginDir(dir) {
  const out = [dir];
  const lib = path.join(dir, 'lib');
  if (fs.existsSync(path.join(lib, 'emotion.js')) && path.resolve(lib) !== path.resolve(dir)) out.unshift(lib);
  return out;
}

function candidateDirs(cfg) {
  const out = [];
  const add = (dir) => {
    if (!dir) return;
    for (const expanded of expandPluginDir(path.resolve(dir))) {
      if (!out.some((entry) => entry.dir === expanded)) out.push({ dir: expanded });
    }
  };
  if (cfg && cfg.pluginDir) add(cfg.pluginDir);
  const starts = [process.cwd(), TOOLS_DIR, ROOT_DIR];
  for (const start of starts) {
    let cur = start;
    for (;;) {
      add(path.join(cur, 'node_modules', 'dsh-onebot-qq', 'lib'));
      const pluginRoot = path.join(cur, 'plugin');
      add(path.join(pluginRoot, 'lib'));
      add(pluginRoot);
      add(path.join(pluginRoot, 'dsh-onebot-qq', 'lib'));
      add(path.join(pluginRoot, 'dsh-onebot-qq'));
      try {
        for (const ent of fs.readdirSync(pluginRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          add(path.join(pluginRoot, ent.name, 'lib'));
          add(path.join(pluginRoot, ent.name));
        }
      } catch { /* plugin directory may not exist at this level */ }
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return out;
}

function resolvePluginDir(cfg, moduleNames = ['emotion.js']) {
  const names = Array.isArray(moduleNames) ? moduleNames : [moduleNames];
  const tried = [];
  for (const { dir } of candidateDirs(cfg)) {
    if (!tried.includes(dir)) tried.push(dir);
    if (names.every((name) => fs.existsSync(path.join(dir, name)))) return dir;
  }
  throw new Error(
    '找不到插件层模块（' + names.join('、') + '）。请设置环境变量 COMPANION_PLUGIN_DIR，' +
    '或在 tools/config.json 中设置 pluginDir；它应指向包含这些 .js 模块的目录（通常是插件包的 lib/）。' +
    '已查找：' + (tried.length ? tried.join(' | ') : '（无）')
  );
}

/** 从同一个插件目录加载一组模块，返回 { dir, modules: { 'emotion': import(), ... } }。 */
async function loadPluginModules(cfg, names) {
  const dir = resolvePluginDir(cfg, names);
  const modules = {};
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      modules[name.replace(/\.js$/, '')] = await import(pathToFileURL(file).href);
    } catch (error) {
      throw new Error('加载插件模块失败：' + file + '（' + (error && error.message ? error.message : error) + '）');
    }
  }
  return { dir, modules };
}

async function loadPlugin(cfg, name) {
  const { modules } = await loadPluginModules(cfg, [name]);
  return modules[name.replace(/\.js$/, '')];
}

module.exports = { resolvePluginDir, loadPluginModules, loadPlugin, candidateDirs };
