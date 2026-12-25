// 陪看浏览器扩展的静态检查：不启动浏览器、不联网、不打开任何页面。
// 检查 MV3 清单、权限范围是否克制、引用的文件是否都在、内联脚本与 JS 语法。
// 用法：node tests/watch-extension-check.cjs [扩展目录]（默认 extras/watch-together/extension）
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

const dir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', 'extras', 'watch-together', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
}

check('manifest_version == 3', manifest.manifest_version === 3, String(manifest.manifest_version));
check('name/version present', Boolean(manifest.name && manifest.version), manifest.name + ' ' + manifest.version);
const allowedHosts = ['https://www.douyin.com/*'];
check('host_permissions only douyin', JSON.stringify(manifest.host_permissions) === JSON.stringify(allowedHosts), JSON.stringify(manifest.host_permissions));
const perms = [...manifest.permissions].sort();
check('permissions == tabs/scripting/storage', JSON.stringify(perms) === JSON.stringify(['scripting', 'storage', 'tabs']), perms.join(','));
check('no <all_urls> / broad hosts', !JSON.stringify(manifest).includes('<all_urls>') && !JSON.stringify(manifest).includes('http://*/*'));
const cs = manifest.content_scripts || [];
check('content script only douyin', cs.length === 1 && JSON.stringify(cs[0].matches) === JSON.stringify(allowedHosts), JSON.stringify(cs.map((x) => x.matches)));
check('service_worker declared', Boolean(manifest.background && manifest.background.service_worker), manifest.background && manifest.background.service_worker);
check('action popup declared', Boolean(manifest.action && manifest.action.default_popup), manifest.action && manifest.action.default_popup);
check('command grab-current declared', Boolean(manifest.commands && manifest.commands['grab-current']), manifest.commands && manifest.commands['grab-current'] && manifest.commands['grab-current'].suggested_key.default);

// 清单里提到的文件都得在。
const refs = new Set(['manifest.json']);
if (manifest.background) refs.add(manifest.background.service_worker);
if (manifest.action && manifest.action.default_popup) refs.add(manifest.action.default_popup);
if (manifest.options_ui && manifest.options_ui.page) refs.add(manifest.options_ui.page);
for (const c of cs) for (const f of c.js || []) refs.add(f);
const missing = [];
for (const r of refs) if (!fs.existsSync(path.join(dir, r))) missing.push(r);
check('all manifest-referenced files exist', missing.length === 0, missing.join(',') || [...refs].join(', '));

// HTML 里不许有远程脚本；每个 JS 过 node --check。
for (const h of ['popup.html', 'options.html']) {
  const text = fs.readFileSync(path.join(dir, h), 'utf8');
  const remote = /<script[^>]+src\s*=\s*["']https?:/i.test(text);
  check(h + ' has no remote script', !remote, '');
}
const js = fs.readdirSync(dir).filter((x) => x.endsWith('.js')).sort();
for (const f of js) {
  const r = cp.spawnSync(process.execPath, ['--check', path.join(dir, f)], { encoding: 'utf8' });
  check('node --check ' + f, r.status === 0, r.status === 0 ? '' : (r.stderr || '').split('\n')[0].slice(0, 160));
}

const bad = results.filter((r) => !r.ok);
console.log(`\nWATCH EXTENSION CHECK SUMMARY: ${results.length - bad.length}/${results.length} passed`);
if (bad.length) process.exitCode = 1;
