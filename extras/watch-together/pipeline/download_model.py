# -*- coding: utf-8 -*-
"""下载 OpenBMB/MiniCPM-V-4-int4 到本机目录（从 ModelScope 断点续传）。

用法:
  python download_model.py <DEST> [--repo OpenBMB/MiniCPM-V-4-int4]

权重不随仓库分发；下载和使用前请阅读上游模型卡与许可（README 有来源说明）。
需要: pip install requests
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path


def _safe_target(dest: Path, rel: str) -> Path:
    target = (dest / rel.replace("/", os.sep)).resolve()
    if target != dest and dest not in target.parents:
        raise ValueError(f"unexpected path from remote listing: {rel}")
    return target


def main():
    ap = argparse.ArgumentParser(description="从 ModelScope 下载 MiniCPM-V-4-int4 模型文件")
    ap.add_argument("dest", help="本地目标目录")
    ap.add_argument("--repo", default="OpenBMB/MiniCPM-V-4-int4", help="ModelScope 模型仓库")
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
    data = r.json()["Data"]["Files"]
    files = [f for f in data if f.get("Type") != "tree"]
    print("FILE_COUNT", len(files), flush=True)
    total = sum(f.get("Size") or 0 for f in files)
    print(f"TOTAL_MB {total / 1e6:.1f}", flush=True)

    for f in sorted(files, key=lambda x: -(x.get("Size") or 0)):
        rel = f["Path"]
        if rel.startswith("."):
            continue
        target = _safe_target(dest, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        want = f.get("Size") or 0
        if target.exists() and target.is_file() and target.stat().st_size == want and want > 0:
            print("SKIP", rel, flush=True)
            continue
        url = base + rel.replace(" ", "%20")
        for attempt in range(5):
            try:
                have = target.stat().st_size if target.exists() else 0
                if have > want > 0:
                    have = 0
                headers = {"Range": f"bytes={have}-"} if have else {}
                t0 = time.time()
                with requests.get(url, stream=True, timeout=60, headers=headers) as resp:
                    resp.raise_for_status()
                    mode = "ab" if have and resp.status_code == 206 else "wb"
                    done = have if mode == "ab" else 0
                    with open(target, mode) as out:
                        for chunk in resp.iter_content(1024 * 1024):
                            if chunk:
                                out.write(chunk)
                                done += len(chunk)
                if want and target.stat().st_size != want:
                    raise IOError(f"size mismatch {target.stat().st_size} != {want}")
                print(f"DONE {rel} {target.stat().st_size / 1e6:.1f}MB in {time.time() - t0:.1f}s", flush=True)
                break
            except Exception as e:
                print(f"RETRY {rel} attempt {attempt + 1}: {e}", flush=True)
                time.sleep(3)
        else:
            print("FAILED", rel, flush=True)
            sys.exit(1)
    print("ALL_DONE", flush=True)


if __name__ == "__main__":
    main()
