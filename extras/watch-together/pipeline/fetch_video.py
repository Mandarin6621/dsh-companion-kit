# -*- coding: utf-8 -*-
"""Fetch one Douyin video (metadata + mp4) into a local directory, using Playwright.

用法:
  python fetch_video.py <video-id-or-url> [--out DIR] [--profile DIR] [--headed] [--config FILE]

依赖（装在 fetch_python 指向的 Python 环境里）：
  pip install requests playwright
  python -m playwright install chromium

浏览器配置目录只保存在本机（默认 <work_dir>/browser-profile）。
有些视频需要已登录的抖音会话：首次可加 --headed 手动登录，登录态会保存在这个 profile 中。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

from config import (
    ConfigError,
    browser_profile_dir,
    load_config,
    work_dir_of,
)


def _clean_old_responses(outdir: Path):
    for old in outdir.glob("resp_*.json"):
        try:
            old.unlink()
        except OSError:
            pass


def main():
    ap = argparse.ArgumentParser(description="用 Playwright 按视频 ID 或链接抓取抖音视频与元数据")
    ap.add_argument("target", help="抖音视频 ID 或 http(s) 链接")
    ap.add_argument("--out", default="", help="输出目录（默认 work_dir/fetch-<id>）")
    ap.add_argument("--profile", default="", help="Playwright 持久化浏览器配置目录（默认取配置 browser_profile）")
    ap.add_argument("--headed", action="store_true", help="显示浏览器窗口（可用来手动登录）；默认无头")
    ap.add_argument("--config", default=None, help="config.json 路径；默认同目录 config.json 或 WATCH_TOGETHER_CONFIG")
    args = ap.parse_args()

    try:
        cfg = load_config(args.config)
        if args.out:
            outdir = Path(args.out).expanduser().resolve()
        else:
            m = (
                re.search(r"/video/(\d+)", args.target)
                or re.search(r"[?&](?:modal_id|vid)=(\d+)", args.target)
                or re.search(r"(?<!\d)(\d{15,25})(?!\d)", args.target)
            )
            outdir = work_dir_of(cfg) / (f"fetch-{m.group(1)}" if m else f"fetch-{int(time.time())}")
        profile = Path(args.profile).expanduser().resolve() if args.profile else browser_profile_dir(cfg)
        headless = cfg["fetch_headless"] and not args.headed
    except ConfigError as e:
        print(f"CONFIG_ERROR: {e}", file=sys.stderr)
        sys.exit(2)

    outdir.mkdir(parents=True, exist_ok=True)
    profile.mkdir(parents=True, exist_ok=True)

    _clean_old_responses(outdir)

    target = args.target.strip()
    if re.match(r"^https?://", target, re.I):
        url = target
    else:
        if not re.fullmatch(r"\d{6,}", target):
            print("target 必须是纯数字视频 ID，或 http(s) 链接", file=sys.stderr)
            sys.exit(2)
        url = f"https://www.douyin.com/video/{target}"

    try:
        import requests
        from playwright.sync_api import sync_playwright
    except ImportError as e:
        print(
            f"MISSING_DEPENDENCY: {e}\n"
            "  请给 fetch_python 指向的环境安装 requests、playwright，"
            "并运行 python -m playwright install chromium（见 README）。",
            file=sys.stderr,
        )
        sys.exit(2)

    captured = []

    def on_response(resp):
        u = resp.url
        if any(k in u for k in ("aweme/detail", "comment/list")):
            try:
                body = resp.text()
            except Exception:
                body = ""
            if body and len(body) < 3_000_000:
                captured.append(1)
                with open(outdir / f"resp_{len(captured)}.json", "w", encoding="utf-8") as f:
                    f.write(body)

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            str(profile),
            headless=headless,
            args=["--no-sandbox", "--disable-blink-features=AutomationControlled", "--mute-audio"],
            viewport={"width": 1280, "height": 800},
            locale="zh-CN",
        )
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.on("response", on_response)
        # 抖音有时会重置连接（ERR_CONNECTION_RESET）：多试几次，每次给页面留出加载 detail/comment 接口的时间
        for attempt in range(1, 4):
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=45000)
            except Exception as e:
                print(f"goto err attempt {attempt}: {str(e).splitlines()[0][:120]}", flush=True)
            for _ in range(12):
                page.wait_for_timeout(1500)
                if captured:
                    break
            if captured:
                break
            page.wait_for_timeout(1200)
        page.wait_for_timeout(2500)
        try:
            print("TITLE:", page.title()[:120], flush=True)
        except Exception:
            pass
        ctx.close()

    detail = None
    comments = []
    for fn in sorted(os.listdir(outdir)):
        if not fn.startswith("resp_"):
            continue
        try:
            with open(outdir / fn, "r", encoding="utf-8") as f:
                j = json.load(f)
        except Exception:
            continue
        if isinstance(j, dict) and j.get("aweme_detail"):
            detail = j["aweme_detail"]
        if isinstance(j, dict) and "comments" in j and j.get("comments"):
            comments.extend(j["comments"])
    if not detail:
        print("NO_DETAIL", flush=True)
        sys.exit(1)

    dur = detail.get("duration") or (detail.get("video") or {}).get("duration") or 0
    print("DESC:", detail.get("desc"))
    print("AUTHOR:", (detail.get("author") or {}).get("nickname"))
    print("DURATION_S:", round(dur / 1000, 1) if dur > 1000 else dur)
    st = detail.get("statistics") or {}
    print("STATS:", {k: v for k, v in st.items() if k in ("digg_count", "comment_count", "share_count")})
    cs = sorted(
        {c.get("cid"): c for c in comments if c.get("cid")}.values(),
        key=lambda c: c.get("digg_count", 0),
        reverse=True,
    )
    for c in cs[:5]:
        print("HOT_COMMENT", c.get("digg_count"), (c.get("user") or {}).get("nickname"), ":", (c.get("text") or "")[:80])

    urls = ((detail.get("video") or {}).get("play_addr") or {}).get("url_list") or []
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        "Referer": "https://www.douyin.com/",
    }
    out = outdir / "video.mp4"
    for u in urls[:3]:
        try:
            with requests.get(u, headers=headers, timeout=40, stream=True) as r:
                if r.status_code == 200 and (
                    int(r.headers.get("content-length") or 0) > 100000
                    or "video" in (r.headers.get("content-type") or "")
                ):
                    with open(out, "wb") as f:
                        for ch in r.iter_content(1 << 16):
                            f.write(ch)
                    break
        except Exception as e:
            print("dl err", e)

    ok = out.is_file() and out.stat().st_size > 0
    print("DOWNLOADED:", ok, out.stat().st_size if ok else 0)
    print("OUTDIR:", outdir)
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
