'use strict';
// Watch Together · 陪看助手 — background service worker
//
// 做什么：
//   1) 和用户配置的本机 WebSocket 桥接保持连接（默认 ws://127.0.0.1:17321，仅允许回环地址）；
//   2) 只有用户点扩展按钮 / 按快捷键 / 贴入链接，或本机桥接明确发来 grab 请求时，
//      才去读当前激活的抖音标签页，把「当前这条」的链接递给本机；
//   3) 平时只发 hello / ping 心跳，不读取页面内容，不向任何外部地址发送数据。

const DEFAULT_ENDPOINT = 'ws://127.0.0.1:17321';
const VERSION = '0.2.0';
const LOOPBACK_RE = /^wss?:\/\/(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?(?:\/[\w\-./?%&=]*)?$/i;

let endpoint = DEFAULT_ENDPOINT;
let ws = null;
let reconnectTimer = null;
let pingTimer = null;
let lastGrab = null; // { at, ok, url?, videoId?, via?, reason? }
let started = false;

function validEndpoint(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  const m = v.match(LOOPBACK_RE);
  if (!m) return null;
  if (m[1] !== undefined) {
    const port = Number(m[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  return v;
}

function isOpen() {
  return !!(ws && ws.readyState === WebSocket.OPEN);
}

function cleanupPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function reply(obj) {
  try {
    if (isOpen()) {
      ws.send(JSON.stringify(obj));
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

function scheduleReconnect() {
  if (!started || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 3000);
}

function connect() {
  if (!started) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  let socket;
  try {
    socket = new WebSocket(endpoint);
  } catch {
    scheduleReconnect();
    return;
  }
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    reply({ type: 'hello', role: 'watch-together-extension', version: VERSION });
    cleanupPing();
    pingTimer = setInterval(() => { reply({ type: 'ping' }); }, 20000);
  };
  socket.onmessage = (ev) => {
    if (ws !== socket) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'grab' && msg.requestId) {
      // 由本机桥接转达的用户请求（例如在聊天里说「看这条」）时才抓当前标签页
      handleGrab(msg.requestId, 'local-request');
    }
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    cleanupPing();
    scheduleReconnect();
  };
  socket.onerror = () => {
    if (ws === socket) {
      try { socket.close(); } catch { /* ignore */ }
    }
  };
}

function resetConnection() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  cleanupPing();
  const old = ws;
  ws = null;
  if (old) {
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    try { old.close(); } catch { /* ignore */ }
  }
  connect();
}

function init() {
  chrome.storage.local.get({ wsEndpoint: DEFAULT_ENDPOINT }, (items) => {
    endpoint = validEndpoint(items.wsEndpoint) || DEFAULT_ENDPOINT;
    started = true;
    connect();
  });
}

// 在页面里运行的提取函数：既可作 content script 的 message 处理，也可被注入兜底。
// 注意：该函数会被 chrome.scripting.executeScript 序列化后注入页面，必须自包含（不能引用外部变量）。
function pageExtract() {
  const href = location.href;
  const out = { url: null, title: document.title || '', videoId: null, via: '' };
  const m1 = href.match(/douyin\.com\/(?:.*\/)?video\/(\d+)/);
  if (m1) {
    out.videoId = m1[1];
    out.url = 'https://www.douyin.com/video/' + m1[1];
    out.via = 'location';
    return out;
  }
  try {
    const u = new URL(href);
    const mid = u.searchParams.get('modal_id') || u.searchParams.get('vid');
    if (mid && /^\d{6,}$/.test(mid)) {
      out.videoId = mid;
      out.url = 'https://www.douyin.com/video/' + mid;
      out.via = 'query';
      return out;
    }
  } catch { /* ignore */ }

  // 找当前正在看的那条：优先正在播放且可见面积最大的 video
  let best = null;
  let bestScore = -1;
  const vids = [...document.querySelectorAll('video')];
  for (const v of vids) {
    const r = v.getBoundingClientRect();
    const vw = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
    const vh = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    const area = vw * vh;
    if (area < 20000) continue;
    const score = area + (!v.paused ? 1e9 : 0) + (v.readyState >= 2 ? 1e6 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  if (!best) {
    out.reason = 'no-video-element';
    return out;
  }
  const vr = best.getBoundingClientRect();
  const overlaps = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
    * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const vr2 = { left: vr.left, right: vr.right, top: vr.top, bottom: vr.bottom };
  let bestLink = null;
  let bestOv = -1;
  const anchors = [...document.querySelectorAll('a[href*="/video/"], a[href*="modal_id="], a[href*="/note/"], a[href*="douyin.com"]')];
  for (const a of anchors) {
    const r = a.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const ov = overlaps(vr2, { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    // 也接受位于 video 附近（同一张卡片）的小链接
    const near = Math.hypot(
      (r.left + r.right) / 2 - (vr.left + vr.right) / 2,
      (r.top + r.bottom) / 2 - (vr.top + vr.bottom) / 2,
    ) < Math.max(vr.width, 900);
    const score = ov + (near ? 1 : 0);
    if (ov > 0 || near) {
      const aurl = a.href || '';
      const mm = aurl.match(/\/video\/(\d+)/) || aurl.match(/[?&](?:modal_id|vid)=(\d+)/);
      if (mm && score > bestOv) {
        bestOv = score;
        bestLink = { id: mm[1], url: aurl };
      }
    }
  }
  // 再在 video 的祖先里找带 video id 的 data-* 属性 / 链接
  if (bestLink) {
    out.videoId = bestLink.id;
    out.url = 'https://www.douyin.com/video/' + bestLink.id;
    out.via = 'overlap-link';
    return out;
  }
  let el = best;
  for (let depth = 0; el && depth < 8; depth += 1, el = el.parentElement) {
    const links = el.querySelectorAll ? el.querySelectorAll('a[href]') : [];
    for (const a of links) {
      const mm = (a.href || '').match(/\/video\/(\d+)/) || (a.href || '').match(/[?&](?:modal_id|vid)=(\d+)/);
      if (mm) {
        out.videoId = mm[1];
        out.url = 'https://www.douyin.com/video/' + mm[1];
        out.via = 'ancestor-link';
        return out;
      }
    }
    // data-e2e / 属性里藏着 aweme id 的情况
    for (const attr of el.attributes || []) {
      if (attr && /^\d{15,25}$/.test(attr.value || '')) {
        out.videoId = attr.value;
        out.url = 'https://www.douyin.com/video/' + attr.value;
        out.via = 'attr:' + attr.name;
        return out;
      }
    }
  }
  // 最后兜底：页面地址原样交回去（若还是首页，本机那边可能读不出具体视频；诚实标出来）
  out.via = 'fallback-location';
  out.url = href;
  return out;
}

async function handleGrab(requestId, trigger) {
  if (!requestId && !isOpen()) {
    return { ok: false, reason: 'not-connected' };
  }
  const finishFail = (reason) => {
    lastGrab = { at: Date.now(), ok: false, reason };
    if (requestId) reply({ type: 'grab-result', requestId, ok: false, reason });
    return lastGrab;
  };
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id || !/^https:\/\/www\.douyin\.com\//i.test(tab.url || '')) {
      return finishFail('not-douyin');
    }
    let r = null;
    try {
      r = await chrome.tabs.sendMessage(tab.id, { type: 'watch-get-current-video' });
    } catch { /* content script not ready */ }
    if (!r || !r.url) {
      try {
        const inj = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pageExtract });
        r = inj && inj[0] && inj[0].result;
      } catch { /* ignore */ }
    }
    if (!r || !r.url) return finishFail('extract-failed');

    if (requestId) {
      lastGrab = { at: Date.now(), ok: true, url: r.url, videoId: r.videoId || null, via: r.via || '' };
      reply({
        type: 'grab-result',
        requestId,
        ok: true,
        url: r.url,
        videoId: r.videoId || null,
        title: r.title || tab.title || '',
        via: r.via || '',
      });
      return lastGrab;
    }

    const sent = reply({
      type: 'link',
      url: r.url,
      videoId: r.videoId || null,
      title: r.title || tab.title || '',
      via: r.via || '',
      trigger: trigger || 'button',
      at: Date.now(),
    });
    if (!sent) {
      lastGrab = { at: Date.now(), ok: false, reason: 'not-connected' };
      return lastGrab;
    }
    lastGrab = { at: Date.now(), ok: true, url: r.url, videoId: r.videoId || null, via: r.via || '' };
    return lastGrab;
  } catch (e) {
    return finishFail(String((e && e.message) || e));
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return undefined;
  if (msg.type === 'watch-status') {
    sendResponse({ paired: isOpen(), endpoint, lastGrab });
    return true;
  }
  if (msg.type === 'watch-grab-active') {
    handleGrab(null, 'button')
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }
  if (msg.type === 'watch-manual-link' && typeof msg.url === 'string') {
    const url = msg.url.trim();
    if (!/^https?:\/\//i.test(url)) {
      sendResponse({ ok: false, reason: 'bad-url' });
      return true;
    }
    if (!isOpen()) {
      lastGrab = { at: Date.now(), ok: false, reason: 'not-connected' };
      sendResponse({ ok: false, reason: 'not-connected' });
      return true;
    }
    const sent = reply({ type: 'link', url, via: 'manual', trigger: 'manual', at: Date.now() });
    lastGrab = sent
      ? { at: Date.now(), ok: true, url, via: 'manual' }
      : { at: Date.now(), ok: false, reason: 'not-connected' };
    sendResponse({ ok: sent, reason: sent ? '' : 'not-connected' });
    return true;
  }
  if (msg.type === 'watch-reconnect') {
    resetConnection();
    sendResponse({ ok: true });
    return true;
  }
  return undefined;
});

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command === 'grab-current') handleGrab(null, 'shortcut');
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.wsEndpoint) return;
  endpoint = validEndpoint(changes.wsEndpoint.newValue) || DEFAULT_ENDPOINT;
  if (started) resetConnection();
});

chrome.runtime.onStartup.addListener(() => { if (started) connect(); });
chrome.runtime.onInstalled.addListener(() => { if (started) connect(); });

// service worker 可能被休眠；定时自唤醒重连（尽量保持在线）
setInterval(() => {
  if (started && (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING)) connect();
}, 25000);

init();
