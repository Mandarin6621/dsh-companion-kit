# -*- coding: utf-8 -*-
"""本地看抖音视频的一站式脚本：本地画面理解 + 本地语音转写 → 文字时间线。

用法（先用 config.example.json 生成 config.json）:
  python watch_video.py --url "https://www.douyin.com/video/<视频ID>"
  python watch_video.py --id <视频ID> --out "<本机输出目录>"
  python watch_video.py --dir "<已有视频目录，含 video.mp4>" --skip-fetch

流程:
  0. 显存检查：已占用超过阈值（默认 2300 MiB，见配置 busy_mib）时直接退出码 3，不抢显卡。
  1. 抓取视频信息与 mp4（或复用已有 video.mp4）。
  2. FFmpeg 抽 1fps 帧 + 16k 单声道 wav。
  3. faster-whisper 转写（默认 CPU int8，不占显存）；进程退出即释放。
  4. MiniCPM-V-4-int4 逐段读画面、抄屏幕文字；进程退出即释放。
  5. 画面与声音按秒对齐成 combined_timeline.txt（另存逐秒全文 combined_timeline_full.txt）。

所有本机路径、模型位置、Python / FFmpeg 位置都来自配置，见 README 与 config.example.json。
"""
from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from config import (
    ConfigError,
    HERE,
    load_config,
    require_model_dir,
    resolve_executable,
    work_dir_of,
)


def smi():
    """返回 (已用显存 MiB, 总显存 MiB)；没有 nvidia-smi 时返回 (None, None)。"""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            text=True, timeout=5,
        ).strip().splitlines()[0]
        used, total = [int(x.strip()) for x in out.split(",")]
        return used, total
    except Exception:
        return None, None


def run(cmd, desc):
    print(f"\n>>> {desc}", flush=True)
    t0 = time.time()
    r = subprocess.run(cmd)
    if r.returncode != 0:
        print(f"FAILED({r.returncode}): {desc}", flush=True)
        sys.exit(r.returncode if r.returncode > 0 else 1)
    print(f"<<< {desc} done in {time.time() - t0:.1f}s", flush=True)


def extract_video_id(text):
    """从抖音链接里找视频 ID；普通链接、带 modal_id 的链接、纯数字串都支持。"""
    text = (text or "").strip()
    m = re.search(r"/video/(\d+)", text)
    if not m:
        m = re.search(r"[?&](?:modal_id|vid)=(\d+)", text)
    if m:
        return m.group(1)
    m = re.search(r"(?<!\d)(\d{15,25})(?!\d)", text)
    return m.group(1) if m else ""


def main():
    ap = argparse.ArgumentParser(description="本地看抖音视频：抽帧 + 语音转写 → 文字时间线")
    ap.add_argument("--config", default=None, help="config.json 路径；默认同目录 config.json 或 WATCH_TOGETHER_CONFIG")
    ap.add_argument("--id", default="", help="抖音视频 ID（纯数字）")
    ap.add_argument("--url", default="", help="抖音视频链接（也接受带视频 ID 的分享链接）")
    ap.add_argument("--out", default="", help="输出目录；不给则用 work_dir/watch-<id>")
    ap.add_argument("--dir", default="", help="已有视频目录（含 video.mp4）")
    ap.add_argument("--skip-fetch", action="store_true", help="不抓取，只处理已有 video.mp4")
    ap.add_argument("--recrawl", action="store_true", help="即使目录里已有 video.mp4 也重新抓取")
    ap.add_argument("--chunk", type=int, default=None, help="VLM 每段帧数（默认取配置 vlm_chunk）")
    ap.add_argument("--slice", type=int, default=None, help="VLM max_slice_nums（默认取配置 vlm_slice）")
    ap.add_argument("--busy-mib", type=int, default=None, help="显存占用超过此值视为忙，退出码 3（默认取配置 busy_mib）")
    ap.add_argument("--force", action="store_true", help="忽略显存忙检查")
    ap.add_argument("--keep-media", action="store_true", help="保留 audio.wav、frames1/ 与抓取响应 resp_*.json")
    ap.add_argument("--no-frames", action="store_true", help="只做声音转写，不跑画面模型")
    args = ap.parse_args()

    try:
        cfg = load_config(args.config)
        ffmpeg = resolve_executable(cfg, "ffmpeg")
        py = resolve_executable(cfg, "python", fallback=sys.executable)
        fetch_py = resolve_executable(cfg, "fetch_python", fallback=py)
        asr_model = require_model_dir(cfg, "asr_model")
        vlm_model = None if args.no_frames else require_model_dir(cfg, "vlm_model")
        wd = work_dir_of(cfg)
    except ConfigError as e:
        print(f"CONFIG_ERROR: {e}", file=sys.stderr, flush=True)
        sys.exit(2)

    busy_mib = cfg["busy_mib"] if args.busy_mib is None else args.busy_mib
    chunk = cfg["vlm_chunk"] if args.chunk is None else args.chunk
    slice_nums = cfg["vlm_slice"] if args.slice is None else args.slice
    if chunk < 1 or slice_nums < 1:
        print("CONFIG_ERROR: chunk / slice 必须 ≥ 1", file=sys.stderr)
        sys.exit(2)

    if args.id.strip() and not re.fullmatch(r"\d{6,}", args.id.strip()):
        print("need a numeric --id, or use --url", file=sys.stderr)
        sys.exit(2)
    vid = args.id.strip() or extract_video_id(args.url)
    fetch_target = vid or args.url.strip()

    if args.dir:
        outdir = Path(args.dir).expanduser().resolve()
    elif args.out:
        outdir = Path(args.out).expanduser().resolve()
    elif vid:
        outdir = wd / f"watch-{vid}"
    elif args.url.strip():
        outdir = wd / ("watch-" + time.strftime("%Y%m%d-%H%M%S"))
    else:
        print("need --id/--url/--dir", file=sys.stderr)
        sys.exit(2)
    outdir.mkdir(parents=True, exist_ok=True)

    # 0. busy guard
    if not args.force:
        used, total = smi()
        print(f"VRAM before start: {used} / {total} MiB (busy threshold {busy_mib})", flush=True)
        if used is not None and used > busy_mib:
            print(f"BUSY: 显存占用 {used} MiB 超过阈值 {busy_mib} MiB，不启动本地看片。", flush=True)
            sys.exit(3)

    video = outdir / "video.mp4"
    # 1. fetch
    reuse = (not args.recrawl) and video.exists() and video.stat().st_size > 100000
    if reuse:
        print(f"REUSE_VIDEO: {video} ({video.stat().st_size} bytes)，跳过抓取", flush=True)
    elif not args.skip_fetch:
        if not fetch_target:
            print("cannot fetch: no video id/url", file=sys.stderr)
            sys.exit(2)
        cmd = [fetch_py, "-X", "utf8", str(HERE / "fetch_video.py"), fetch_target, "--out", str(outdir)]
        if args.config:
            cmd += ["--config", str(args.config)]
        run(cmd, "抓取抖音视频")
    if not video.exists() or video.stat().st_size < 100000:
        print(f"NO_VIDEO: {video}", file=sys.stderr)
        sys.exit(1)

    # 2. frames + audio
    frames_dir = outdir / "frames1"
    audio = outdir / "audio.wav"
    if not args.no_frames:
        frames_dir.mkdir(parents=True, exist_ok=True)
        for f in frames_dir.iterdir():
            if f.is_file() and f.suffix.lower() == ".jpg":
                f.unlink()
        run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(video),
             "-vf", "fps=1", "-q:v", "2", str(frames_dir / "%04d.jpg")],
            "抽 1fps 画面",
        )
        n = len([f for f in frames_dir.iterdir() if f.suffix.lower() == ".jpg"])
        print("FRAMES:", n, flush=True)
        if n == 0:
            print("NO_FRAMES_EXTRACTED", file=sys.stderr)
            sys.exit(1)
    run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(video),
         "-vn", "-ac", "1", "-ar", "16000", str(audio)],
        "提取音频 wav",
    )

    # 3. ASR
    asr_out = outdir / "asr.txt"
    asr_cmd = [
        py, "-X", "utf8", str(HERE / "transcribe_audio.py"), str(audio), str(asr_out),
        "--model", asr_model,
        "--device", cfg["asr_device"],
        "--compute", cfg["asr_compute"],
        "--beam", str(cfg["asr_beam"]),
        "--language", cfg["asr_language"],
    ]
    if args.config:
        asr_cmd += ["--config", str(args.config)]
    run(asr_cmd, f"faster-whisper 转写（{cfg['asr_device']} / {cfg['asr_compute']}）")
    used, _ = smi()
    if used is not None:
        print(f"VRAM after ASR process exit: {used} MiB", flush=True)

    # 4. VLM
    vlm_out = outdir / "vlm"
    if not args.no_frames:
        if not args.force:
            used, total = smi()
            if used is not None and used > busy_mib:
                print(f"BUSY_AFTER_ASR: 显存被占到 {used} MiB，先不跑画面模型。", flush=True)
                sys.exit(3)
        vlm_cmd = [
            py, "-X", "utf8", str(HERE / "watch_local.py"),
            "--frames-dir", str(frames_dir), "--out", str(vlm_out),
            "--chunk", str(chunk), "--slice", str(slice_nums), "--model", vlm_model,
        ]
        if args.config:
            vlm_cmd += ["--config", str(args.config)]
        run(vlm_cmd, "MiniCPM-V-4-int4 读画面")
    used, _ = smi()
    if used is not None:
        print(f"VRAM after VLM process exit: {used} MiB", flush=True)

    # 5. merge timeline
    vlm_text = ""
    desc_path = vlm_out / "description.txt"
    if desc_path.exists():
        vlm_text = desc_path.read_text(encoding="utf-8")
    asr_text = asr_out.read_text(encoding="utf-8") if asr_out.exists() else ""

    sec_vlm = {}
    cur = None
    for line in vlm_text.splitlines():
        line = line.strip()
        if not line:
            continue
        m = re.match(r"\[(\d+)秒\]\s*(.*)", line)
        if m:
            cur = int(m.group(1))
            sec_vlm.setdefault(cur, []).append(m.group(2).strip())
        elif cur is not None and not line.startswith("==="):
            sec_vlm.setdefault(cur, []).append(line)

    # ASR lines may slightly cross seconds
    asr_lines = []
    for line in asr_text.splitlines():
        m = re.match(r"\[([\d.]+)-([\d.]+)\]\s*(.*)", line.strip())
        if m:
            asr_lines.append((float(m.group(1)), float(m.group(2)), m.group(3).strip()))

    # seconds covered: from VLM timestamps, ASR end, or existing frames
    max_v = max(sec_vlm) if sec_vlm else -1
    max_a = int(max((b for _, b, _ in asr_lines), default=0)) + 1
    nfr = 0
    if not args.no_frames and frames_dir.is_dir():
        nfr = len([f for f in frames_dir.iterdir() if f.suffix.lower() == ".jpg"])
    secs = list(range(0, max(max_v + 1, max_a, nfr)))
    rows = []
    for s in secs:
        v = " / ".join(dict.fromkeys(sec_vlm.get(s, []))).strip()
        voice = " ".join(t for a, b, t in asr_lines if max(a, s) < min(b, s + 1))
        parts = []
        if v:
            parts.append("画面/字幕:" + v)
        if voice:
            parts.append("声音:" + voice)
        if parts:
            rows.append((s, " | ".join(parts)))

    # collapse consecutive seconds that carry identical text -> much shorter for the reader
    out_lines = [
        "# 本地看片 · 画面(VLM)+声音(Whisper)合成时间线"
        "（合并了连续重复的秒，只看变化点；逐秒完整稿见 combined_timeline_full.txt）",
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
    comb = outdir / "combined_timeline.txt"
    comb.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    # keep a full per-second version for debugging (no local directory path in it)
    full_lines = ["# 完整逐秒稿"] + [f"[{s:03d}s] {t}" for s, t in rows]
    (outdir / "combined_timeline_full.txt").write_text("\n".join(full_lines) + "\n", encoding="utf-8")
    print("COMBINED:", comb, "chars:", len("\n".join(out_lines)), flush=True)
    print("ALL_DONE", flush=True)

    if not args.keep_media:
        try:
            if audio.exists():
                audio.unlink()
            if frames_dir.exists():
                shutil.rmtree(frames_dir, ignore_errors=True)
            for resp in outdir.glob("resp_*.json"):
                try:
                    resp.unlink()
                except OSError:
                    pass
        except OSError as e:
            print("cleanup skipped:", e, flush=True)


if __name__ == "__main__":
    main()
