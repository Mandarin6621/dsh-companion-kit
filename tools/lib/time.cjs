'use strict';

/** tools/ 脚本共用的小型时间/时区工具（只用 Node 内置的 Intl）。 */

function parts(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const out = {};
  for (const p of fmt.formatToParts(new Date(ms))) out[p.type] = p.value;
  return out;
}

function localDate(ms, timeZone) {
  if (!Number.isFinite(ms)) return '';
  const p = parts(ms, timeZone);
  return p.year + '-' + p.month + '-' + p.day;
}

function localTime(ms, timeZone) {
  if (!Number.isFinite(ms)) return '';
  const p = parts(ms, timeZone);
  return p.hour + ':' + p.minute;
}

function localDateTime(ms, timeZone) {
  if (!Number.isFinite(ms)) return '';
  return localDate(ms, timeZone) + ' ' + localTime(ms, timeZone);
}

/** 纯日历加法（按 UTC 计算，不受时区夏令时影响）。 */
function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
}

/** 把某时区的本地墙钟时间换算为 UTC 毫秒（迭代处理偏移/夏令时）。 */
function zonedTimeToUtc(y, month, day, hour, minute, second, timeZone) {
  const target = Date.UTC(y, month - 1, day, hour, minute, second);
  let ts = target;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  for (let i = 0; i < 3; i++) {
    const p = {};
    for (const piece of fmt.formatToParts(new Date(ts))) p[piece.type] = piece.value;
    const asUTC = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    const diff = target - asUTC;
    if (diff === 0) break;
    ts += diff;
  }
  return ts;
}

/** 某时区里 dateStr（YYYY-MM-DD）00:00:00 对应的 UTC 毫秒。 */
function startOfLocalDay(dateStr, timeZone) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return zonedTimeToUtc(y, m, d, 0, 0, 0, timeZone);
}

function endOfLocalDay(dateStr, timeZone) {
  return startOfLocalDay(addDays(dateStr, 1), timeZone);
}

module.exports = { parts, localDate, localTime, localDateTime, addDays, zonedTimeToUtc, startOfLocalDay, endOfLocalDay };
