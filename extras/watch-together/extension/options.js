'use strict';

const DEFAULT_ENDPOINT = 'ws://127.0.0.1:17321';
const LOOPBACK_RE = /^wss?:\/\/(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?(?:\/[\w\-./?%&=]*)?$/i;

const input = document.getElementById('endpoint');
const msg = document.getElementById('msg');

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

function show(text, ok) {
  msg.textContent = text;
  msg.className = 'msg ' + (ok ? 'ok' : 'bad');
}

chrome.storage.local.get({ wsEndpoint: DEFAULT_ENDPOINT }, (items) => {
  input.value = validEndpoint(items.wsEndpoint) || DEFAULT_ENDPOINT;
});

document.getElementById('save').addEventListener('click', () => {
  const v = validEndpoint(input.value);
  if (!v) {
    show('地址无效：只支持 ws://127.0.0.1:端口 或 ws://localhost:端口（也支持 wss）。', false);
    return;
  }
  chrome.storage.local.set({ wsEndpoint: v }, () => {
    input.value = v;
    show('已保存，后台会用新地址重连。', true);
  });
});

document.getElementById('reset').addEventListener('click', () => {
  chrome.storage.local.set({ wsEndpoint: DEFAULT_ENDPOINT }, () => {
    input.value = DEFAULT_ENDPOINT;
    show('已恢复默认地址。', true);
  });
});
