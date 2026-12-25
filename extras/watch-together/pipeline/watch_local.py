# -*- coding: utf-8 -*-
"""Local MiniCPM-V-4-int4 frame reader.

Usage:
  python watch_local.py --frames-dir <dir with 0001.jpg ... at 1 fps> --out <outdir>
                        [--chunk 12] [--slice 1] [--fps 1] [--prompt-file FILE]

Reads frames in chunks (default 12 seconds per chunk), asks the local VLM to describe
visual changes and transcribe all on-screen text with timestamps, and writes
chunk_XX.txt plus a merged description.txt. Also logs VRAM usage and timings.

模型目录与推理参数来自 config.json / 环境变量（见 README）：
  vlm_model, vlm_chunk, vlm_slice, vlm_max_new_tokens,
  vlm_device, vlm_dtype, vlm_attn_implementation
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time

from config import ConfigError, check_model_dir, load_config, require_model_dir


def smi():
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            text=True, timeout=5,
        ).strip().splitlines()[0]
        used, total = [int(x.strip()) for x in out.split(",")]
        return used, total
    except Exception:
        return None, None


def monitor(stop, log):
    while not stop.is_set():
        used, total = smi()
        if used is not None:
            log.append((round(time.time(), 1), used))
        stop.wait(0.5)


DEFAULT_PROMPT = (
    "你在帮我仔细看一段视频。上面按时间顺序给出了同一段视频里连续的画面，每张图前面标着它对应的秒数。"
    "请只用中文、以紧凑的清单回答三件事：\n"
    "一、画面里有什么：人物/物件/场景，以及动作或画面的变化；\n"
    "二、屏幕上出现的文字：把每一屏能看清的字幕、标题、花字、评论原样抄下来，标明它出现在第几秒；抄不清的字用□代替，不要猜；\n"
    "三、如果某秒的画面看不清或没有文字，就写「无文字」或「看不清」。\n"
    "只写你真正看到的，不要脑补、不要评价、不要客套。每条前用 [秒数] 开头。"
)


def main():
    ap = argparse.ArgumentParser(description="MiniCPM-V-4-int4 批量读帧")
    ap.add_argument("--config", default=None, help="config.json 路径；默认同目录 config.json 或 WATCH_TOGETHER_CONFIG")
    ap.add_argument("--frames-dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--chunk", type=int, default=None, help="每段帧数（默认取配置 vlm_chunk）")
    ap.add_argument("--slice", type=int, default=None, help="max_slice_nums（默认取配置 vlm_slice）")
    ap.add_argument("--fps", type=float, default=1.0, help="sampling fps used for file naming/timestamps")
    ap.add_argument("--prompt-file", default="")
    ap.add_argument("--max-new-tokens", type=int, default=None)
    ap.add_argument("--start", type=int, default=0, help="first second to read")
    ap.add_argument("--end", type=int, default=0, help="stop before this second (0 = to end)")
    ap.add_argument("--model", default=None, help="模型目录（默认取配置 vlm_model）")
    args = ap.parse_args()

    try:
        cfg = load_config(args.config)
        model_path = check_model_dir(args.model, "--model") if args.model else require_model_dir(cfg, "vlm_model")
    except ConfigError as e:
        print(f"CONFIG_ERROR: {e}", file=sys.stderr)
        sys.exit(2)

    chunk = cfg["vlm_chunk"] if args.chunk is None else args.chunk
    slice_nums = cfg["vlm_slice"] if args.slice is None else args.slice
    max_new_tokens = cfg["vlm_max_new_tokens"] if args.max_new_tokens is None else args.max_new_tokens
    if chunk < 1 or slice_nums < 1 or max_new_tokens < 1:
        print("CONFIG_ERROR: chunk / slice / max_new_tokens 必须 ≥ 1", file=sys.stderr)
        sys.exit(2)

    os.makedirs(args.out, exist_ok=True)
    frames = sorted(f for f in os.listdir(args.frames_dir) if f.lower().endswith((".jpg", ".jpeg", ".png")))
    if not frames:
        print("NO_FRAMES")
        sys.exit(2)
    print(f"FRAMES {len(frames)}", flush=True)

    # import heavy libs only after arg parse
    try:
        import torch
        from PIL import Image
        from transformers import AutoModel, AutoTokenizer
    except ImportError as e:
        print(f"MISSING_DEPENDENCY: {e}。请先执行 pip install -r requirements.txt", file=sys.stderr)
        sys.exit(2)

    dtype_name = cfg["vlm_dtype"]
    torch_dtype = getattr(torch, dtype_name, None)
    if not isinstance(torch_dtype, torch.dtype):
        print(f"CONFIG_ERROR: 不支持的 vlm_dtype：{dtype_name}", file=sys.stderr)
        sys.exit(2)
    device = cfg["vlm_device"]
    attn = cfg["vlm_attn_implementation"]
    cuda = torch.cuda.is_available()

    t0 = time.time()
    print("LOADING_MODEL ...", flush=True)
    tokenizer = AutoTokenizer.from_pretrained(model_path, trust_remote_code=True)
    model = AutoModel.from_pretrained(
        model_path, trust_remote_code=True,
        attn_implementation=attn, torch_dtype=torch_dtype,
        device_map=device,
    )
    model = model.eval()
    load_elapsed = time.time() - t0
    print(f"MODEL_LOADED in {load_elapsed:.1f}s", flush=True)

    stop = threading.Event()
    log = []
    th = threading.Thread(target=monitor, args=(stop, log), daemon=True)
    th.start()
    base_used, total = smi()
    print(f"VRAM_BASE_USED_MIB {base_used} / {total}", flush=True)

    prompt = DEFAULT_PROMPT
    if args.prompt_file and os.path.exists(args.prompt_file):
        prompt = open(args.prompt_file, encoding="utf-8").read()
    if os.environ.get("WATCH_PROMPT"):
        prompt = os.environ["WATCH_PROMPT"]

    idxs = list(range(len(frames)))
    chunks = [idxs[i:i + chunk] for i in range(0, len(idxs), chunk)]
    out_parts = []
    peak_torch = 0
    for ci, part in enumerate(chunks):
        sec0 = int(round(part[0] / args.fps))
        sec1 = int(round(part[-1] / args.fps))
        if sec0 < args.start:
            continue
        if args.end and sec0 >= args.end:
            continue
        content = []
        for k in part:
            sec = int(round(k / args.fps))
            content.append(f"[{sec}秒] 下面是第{sec}秒的画面：")
            img = Image.open(os.path.join(args.frames_dir, frames[k])).convert("RGB")
            content.append(img)
        content.append(prompt)
        msgs = [{"role": "user", "content": content}]
        t1 = time.time()
        try:
            ans = model.chat(
                msgs=msgs, image=None, tokenizer=tokenizer,
                max_new_tokens=max_new_tokens, sampling=True,
                temperature=0.2, top_p=0.8, max_slice_nums=slice_nums,
            )
        except Exception as e:
            print(f"CHUNK {ci} ERROR {type(e).__name__}: {e}", flush=True)
            raise
        dt = time.time() - t1
        if cuda:
            peak_torch = max(peak_torch, torch.cuda.max_memory_allocated() / 1024 / 1024)
        used_now, _ = smi()
        text = f"=== 第{sec0}-{sec1}秒（chunk {ci:02d}）===\n{ans}\n"
        with open(os.path.join(args.out, f"chunk_{ci:02d}.txt"), "w", encoding="utf-8") as f:
            f.write(text)
        out_parts.append(text)
        print(
            f"CHUNK {ci:02d} {sec0}-{sec1}s chars={len(ans)} time={dt:.1f}s "
            f"vram_now={used_now}MiB torch_peak={peak_torch:.0f}MiB",
            flush=True,
        )
        if cuda:
            torch.cuda.empty_cache()

    stop.set()
    th.join(timeout=2)
    peak = max((u for _, u in log), default=None)
    stats = {
        "frames": len(frames),
        "chunk": chunk,
        "slice": slice_nums,
        "chunks_done": len(out_parts),
        "peak_vram_used_mib": peak,
        "vram_base_used_mib": base_used,
        "vram_total_mib": total,
        "torch_peak_allocated_mib": round(peak_torch, 1),
        "load_s": round(load_elapsed, 1),
        "frame_count": len(frames),
    }
    with open(os.path.join(args.out, "description.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(out_parts))
    with open(os.path.join(args.out, "stats.json"), "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    print("PEAK_VRAM_USED_MIB", peak, "of", total, "torch_peak", round(peak_torch, 1), flush=True)
    print("ALL_DONE", flush=True)


if __name__ == "__main__":
    main()
