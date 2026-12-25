'use strict';

const dot = document.getElementById('dot');
const statusEl = document.getElementById('status');
const grabBtn = document.getElementById('grab');
const reconnectBtn = document.getElementById('reconnect');
const manualInput = document.getElementById('manual');
const sendManualBtn = document.getElementById('sendManual');
const openOptionsBtn = document.getElementById('openOptions');

const REASONS = {
  'not-connected': '还没连上本机桥接，先确认本机服务在监听配置的地址。',
  'not-douyin': '当前标签页不是 https://www.douyin.com/ 的视频页。',
  'extract-failed': '没抓到当前视频链接，可以试试点开视频后再按一次，或在下面贴分享链接。',
  'bad-url': '这不像一个 http(s) 链接，再看看？',
};

function showLines(lines) {
  statusEl.textContent = '';
  for (const line of lines) {
    if (!line) continue;
    const div = document.createElement('div');
    div.textContent = line;
    statusEl.appendChild(div);
  }
}

function describeReason(reason, fallback) {
  return REASONS[reason] || (fallback || '未知原因') + (reason ? '（' + reason + '）' : '');
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'watch-status' }, (r) => {
    if (chrome.runtime.lastError || !r) {
      dot.classList.remove('on');
      showLines(['扩展后台还没醒，稍等一下再试。']);
      return;
    }
    dot.classList.toggle('on', !!r.paired);
    const lines = [r.paired ? '已连上本机桥接：' + (r.endpoint || '') : '还没连上本机桥接：' + (r.endpoint || '')];
    if (r.lastGrab && r.lastGrab.at) {
      const t = new Date(r.lastGrab.at).toLocaleTimeString();
      lines.push('上次触发 ' + t + '：' + (r.lastGrab.ok
        ? ('成功 ' + (r.lastGrab.url || ''))
        : ('没成功 —— ' + describeReason(r.lastGrab.reason, '没抓到'))));
    }
    showLines(lines);
  });
}

grabBtn.addEventListener('click', () => {
  grabBtn.disabled = true;
  showLines(['正在读当前标签页…']);
  chrome.runtime.sendMessage({ type: 'watch-grab-active' }, (r) => {
    grabBtn.disabled = false;
    if (chrome.runtime.lastError || !r) {
      showLines(['扩展后台没有回应，再试一次。']);
      return;
    }
    if (r.ok) {
      showLines(['已递给本机 ✓', r.url || '']);
      setTimeout(refresh, 600);
    } else {
      showLines(['没有递出去：', describeReason(r.reason, '没抓到')]);
      setTimeout(refresh, 1500);
    }
  });
});

reconnectBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'watch-reconnect' }, () => {
    if (chrome.runtime.lastError) { /* popup 已关闭或后台还没醒 */ }
    setTimeout(refresh, 400);
  });
});

function sendManual() {
  const u = (manualInput.value || '').trim();
  if (!/^https?:\/\//i.test(u)) {
    showLines(['这不像一个 http(s) 链接，再看看？']);
    return;
  }
  sendManualBtn.disabled = true;
  chrome.runtime.sendMessage({ type: 'watch-manual-link', url: u }, (r) => {
    sendManualBtn.disabled = false;
    if (chrome.runtime.lastError || !r) {
      showLines(['扩展后台没有回应，再试一次。']);
      return;
    }
    if (r.ok) {
      manualInput.value = '';
      showLines(['已把链接递给本机 ✓']);
      setTimeout(refresh, 600);
    } else {
      showLines(['没有递出去：', describeReason(r.reason, '没递出去')]);
    }
  });
}

sendManualBtn.addEventListener('click', sendManual);
manualInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendManual();
});
openOptionsBtn.addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
});

refresh();
setInterval(refresh, 1500);
