// 一次跑完仓库自带的离线冒烟测试：不联网、不连 QQ、不碰真实数据与实机 DSH。
// 用法：node tests/run-all.mjs
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const suites = [
  ['插件纯模块冒烟', 'plugin-smoke.mjs'],
  ['宿主桩下的配置默认值', 'host-config-check.mjs'],
  ['CLI 工具与虚构示例', 'tools-smoke.mjs'],
  ['陪看扩展静态检查', 'watch-extension-check.cjs'],
];
let failed = 0;
for (const [label, file] of suites) {
  console.log(`\n========== ${label}（${file}） ==========`);
  const r = spawnSync(process.execPath, [path.join(HERE, file)], { stdio: 'inherit', timeout: 300000 });
  if (r.status !== 0) {
    failed++;
    console.log(`^^^ 未通过：${label}（exit=${r.status}）`);
  }
}
console.log(`\n========== 总结果：${suites.length - failed}/${suites.length} 组通过 ==========`);
if (failed) process.exitCode = 1;
