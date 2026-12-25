'use strict';
// Watch Together · 陪看助手 — 页面脚本（只在 www.douyin.com 待命）
// 不自动采集/上报任何东西；只有后台来问「当前这条视频」时才现场找。

function watchExtractCurrentVideo() {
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
  } catch (e) { /* ignore */ }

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
  const anchors = [...document.querySelectorAll('a[href]')];
  for (const a of anchors) {
    const ah = a.href || '';
    const mm = ah.match(/\/video\/(\d+)/) || ah.match(/[?&](?:modal_id|vid)=(\d+)/);
    if (!mm) continue;
    const r = a.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const ov = overlaps(vr2, { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    const near = Math.hypot(
      (r.left + r.right) / 2 - (vr.left + vr.right) / 2,
      (r.top + r.bottom) / 2 - (vr.top + vr.bottom) / 2,
    ) < Math.max(vr.width, 900);
    const score = ov + (near ? 1 : 0);
    if (ov > 0 || near) {
      if (score > bestOv) {
        bestOv = score;
        bestLink = mm[1];
      }
    }
  }
  if (bestLink) {
    out.videoId = bestLink;
    out.url = 'https://www.douyin.com/video/' + bestLink;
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
    for (const attr of el.attributes || []) {
      if (attr && /^\d{15,25}$/.test(attr.value || '')) {
        out.videoId = attr.value;
        out.url = 'https://www.douyin.com/video/' + attr.value;
        out.via = 'attr:' + attr.name;
        return out;
      }
    }
  }
  out.via = 'fallback-location';
  out.url = href;
  return out;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'watch-get-current-video') {
    try {
      sendResponse(watchExtractCurrentVideo());
    } catch (e) {
      sendResponse({ url: null, error: String((e && e.message) || e) });
    }
    return true;
  }
  return undefined;
});
