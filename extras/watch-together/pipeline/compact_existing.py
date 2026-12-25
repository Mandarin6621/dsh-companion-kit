# -*- coding: utf-8 -*-
"""把旧版本留下的逐秒 combined_timeline.txt 合并成「只保留变化点」的短版。

watch_video.py 的新流程已经内置合并，并同时写出 combined_timeline_full.txt，正常不需要本脚本。
本脚本用于处理旧版留下的逐秒稿（每行形如 "[012s] ..."）。

用法:
  python compact_existing.py <逐秒 combined_timeline.txt>
                             [--out 短版路径] [--full-out 完整逐秒稿路径]

默认：短版覆盖原文件，完整逐秒稿写到同目录 combined_timeline_full.txt
（输入文件名不是 combined_timeline.txt 时写到 <文件名>_full.txt）。写入前先保存完整稿。
输入若已经包含合并后的范围行（[a-b s]，通常是已经处理过的短版），脚本会拒绝修改，避免二次处理。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description="把旧版逐秒 combined_timeline.txt 合并成变化点短版")
    ap.add_argument("input", help="旧版逐秒 combined_timeline.txt")
    ap.add_argument("--out", default="", help="短版输出路径（默认原地覆盖输入文件）")
    ap.add_argument("--full-out", default="", help="完整逐秒稿输出路径")
    args = ap.parse_args()

    src = Path(args.input).expanduser().resolve()
    if not src.is_file():
        print(f"NO_SUCH_FILE: {src}", file=sys.stderr)
        sys.exit(2)
    lines = src.read_text(encoding="utf-8").splitlines()

    has_range_rows = any(re.match(r"^\[\d+-\d+s\]\s", line) for line in lines)
    rows = []
    for line in lines:
        m = re.match(r"^\[(\d+)s\] (.*)$", line)
        if m:
            rows.append((int(m.group(1)), m.group(2)))
    if has_range_rows:
        print("ALREADY_COMPACT: 输入里已经有合并后的范围行（疑似处理过），拒绝修改以免丢数据。", file=sys.stderr)
        sys.exit(1)
    if not rows:
        print("NO_PER_SECOND_ROWS: 输入不是逐秒稿，未修改文件。", file=sys.stderr)
        sys.exit(1)

    if args.full_out:
        full = Path(args.full_out).expanduser().resolve()
    elif src.name == "combined_timeline.txt":
        full = src.with_name("combined_timeline_full.txt")
    else:
        full = src.with_name(src.stem + "_full.txt")
    out = Path(args.out).expanduser().resolve() if args.out else src
    if full == out:
        print("BAD_ARGS: 完整稿和短版不能是同一个文件。", file=sys.stderr)
        sys.exit(2)

    out_lines = [
        "# 本地看片 · 画面(VLM)+声音(Whisper)合成时间线"
        f"（合并连续重复的秒，只看变化点；逐秒完整稿见 {full.name}）",
        "",
    ]
    i = 0
    while i < len(rows):
        s0, txt = rows[i]
        j = i
        while j + 1 < len(rows) and rows[j + 1][0] == rows[j][0] + 1 and rows[j + 1][1] == txt:
            j += 1
        s1 = rows[j][0]
        out_lines.append((f"[{s0:03d}s]" if s0 == s1 else f"[{s0:03d}-{s1:03d}s]") + " " + txt)
        i = j + 1

    # 先保存完整逐秒稿，再写短版
    full.parent.mkdir(parents=True, exist_ok=True)
    out.parent.mkdir(parents=True, exist_ok=True)
    full.write_text("\n".join(lines) + "\n", encoding="utf-8")
    out.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    print("COMPACT_LINES", len(out_lines), "CHARS", len("\n".join(out_lines)))
    print("FULL:", full)
    print("OUT:", out)


if __name__ == "__main__":
    main()
