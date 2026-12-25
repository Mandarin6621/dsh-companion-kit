# -*- coding: utf-8 -*-
"""下载 faster-whisper large-v3-turbo 的 CTranslate2 权重到本机目录（从 ModelScope 断点续传）。

用法:
  python download_turbo.py <DEST> [--repo pengzhendong/faster-whisper-large-v3-turbo]

只取 faster-whisper 运行所需的最小文件集（model.bin、config、tokenizer、vocabulary、preprocessor）。
权重不随仓库分发；上游是 OpenAI Whisper large-v3-turbo（MIT），转换仓库许可以其模型卡为准（README 有说明）。
需要: pip install requests
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

WANT_FILES = [
    "model.bin",
    "config.json",
    "preprocessor_config.json",
    "tokenizer.json",
    "vocabulary.json",
    "configuration.json",
]


def _safe_target(dest: Path, rel: str) -> Path:
    target = (dest / rel.replace("/", os.sep)).resolve()
    if target != dest and dest not in target.parents:
        raise ValueError(f"unexpected path from remote listing: {rel}")
    return target


def main():
    ap = argparse.ArgumentParser(description="从 ModelScope 下载 faster-whisper large-v3-turbo 模型文件")
    ap.add_argument("dest", help="本地目标目录")
    ap.add_argument("--repo", default="pengzhendong/faster-whisper-large-v3-turbo", help="ModelScope 转换仓库")
    args = ap.parse_args()
    try:
        import requests
    except ImportError:
        print("MISSING_DEPENDENCY: pip install requests", file=sys.stderr)
        sys.exit(2)

    dest = Path(args.dest).expanduser().resolve()
    dest.mkdir(parents=True, exist_ok=True)
    repo = args.repo
    api = f"https://www.modelscope.cn/api/v1/models/{repo}/repo/files?Revision=master&Recursive=true"
    base = f"https://www.modelscope.cn/models/{repo}/resolve/master/"

    r = requests.get(api, timeout=40)
    r.raise_for_status()
    files = [f for f in r.json()["Data"]["Files"] if f.get("Type") != "tree"]
    files = [f for f in files if f["Path"] in WANT_FILES]
    print("FILE_COUNT", len(files), "TOTAL_MB", round(sum(f["Size"] for f in files) / 1e6, 1), flush=True)
    if not files:
        print("NO_MATCHING_FILES: 远端文件列表里没有预期文件，检查 --repo 或改用官方下载方式。", file=sys.stderr)
        sys.exit(1)

    for f in sorted(files, key=lambda x: -x["Size"]):
        rel = f["Path"]
        target = _safe_target(dest, rel)
        want = f["Size"]
        if target.exists() and target.is_file() and target.stat().st_size == want:
            print("SKIP", rel, flush=True)
            continue
        url = base + rel.replace(" ", "%20")
        for attempt in range(6):
            try:
                have = target.stat().st_size if target.exists() else 0
                if have > want > 0:
                    have = 0
                headers = {"Range": f"bytes={have}-"} if have else {}
                t0 = time.time()
                with requests.get(url, stream=True, timeout=90, headers=headers) as resp:
                    resp.raise_for_status()
                    mode = "ab" if have and resp.status_code == 206 else "wb"
                    with open(target, mode) as out:
                        for chunk in resp.iter_content(2 * 1024 * 1024):
                            if chunk:
                                out.write(chunk)
                if target.stat().st_size != want:
                    raise IOError(f"size mismatch {target.stat().st_size} != {want}")
                print(f"DONE {rel} {target.stat().st_size / 1e6:.1f}MB in {time.time() - t0:.1f}s", flush=True)
                break
            except Exception as e:
                print(f"RETRY {rel} attempt {attempt + 1}: {type(e).__name__}: {str(e)[:120]}", flush=True)
                time.sleep(3)
        else:
            print("FAILED", rel, flush=True)
            sys.exit(1)
    print("ALL_DONE", flush=True)


if __name__ == "__main__":
    main()
