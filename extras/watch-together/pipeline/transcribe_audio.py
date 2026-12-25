# -*- coding: utf-8 -*-
"""用本地 faster-whisper large-v3-turbo 转写音频。

只接受 16k 单声道 s16 wav（watch_video.py 会用 FFmpeg 生成；这样绕开 PyAV 解码差异）。
输出每行 "[start-end] text"（秒）。

Usage:
  python transcribe_audio.py <16k_mono_s16.wav> <out.txt>
                           [--model DIR] [--device cpu] [--compute int8]
                           [--beam 5] [--language zh] [--config FILE]

模型目录与默认参数来自 config.json / 环境变量（见 README）：
  asr_model, asr_device, asr_compute, asr_beam, asr_language
"""
from __future__ import annotations

import argparse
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
        u, t = [int(x.strip()) for x in out.split(",")]
        return u, t
    except Exception:
        return None, None


def main():
    ap = argparse.ArgumentParser(description="本地 faster-whisper 转写（16k 单声道 s16 wav）")
    ap.add_argument("--config", default=None, help="config.json 路径；默认同目录 config.json 或 WATCH_TOGETHER_CONFIG")
    ap.add_argument("audio")
    ap.add_argument("out")
    ap.add_argument("--model", default=None, help="模型目录（默认取配置 asr_model）")
    ap.add_argument("--device", default=None, help="cpu / cuda（默认取配置 asr_device）")
    ap.add_argument("--compute", default=None, help="int8 / int8_float16 / float16 等（默认取配置 asr_compute）")
    ap.add_argument("--beam", type=int, default=None)
    ap.add_argument("--language", default=None, help="语言代码，如 zh / en（默认取配置 asr_language）")
    args = ap.parse_args()

    try:
        cfg = load_config(args.config)
        model_path = check_model_dir(args.model, "--model") if args.model else require_model_dir(cfg, "asr_model")
    except ConfigError as e:
        print(f"CONFIG_ERROR: {e}", file=sys.stderr)
        sys.exit(2)

    device = args.device if args.device is not None else cfg["asr_device"]
    compute = args.compute if args.compute is not None else cfg["asr_compute"]
    beam = args.beam if args.beam is not None else cfg["asr_beam"]
    language = args.language if args.language is not None else cfg["asr_language"]
    language = (language or "").strip()

    try:
        from faster_whisper import WhisperModel
        import wave
        import numpy as np
    except ImportError as e:
        print(f"MISSING_DEPENDENCY: {e}。请先执行 pip install -r requirements.txt", file=sys.stderr)
        sys.exit(2)

    # read 16k mono s16 wav directly (avoids PyAV decode differences in faster-whisper)
    with wave.open(args.audio, "rb") as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1 and w.getsampwidth() == 2, "expect 16k mono s16 wav"
        waveform = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    print(f"WAV loaded seconds={len(waveform) / 16000:.1f}", flush=True)

    stop = threading.Event()
    peak = [0]
    base = [None]

    def mon():
        while not stop.is_set():
            u, _ = smi()
            if u is not None:
                if base[0] is None:
                    base[0] = u
                peak[0] = max(peak[0], u)
            stop.wait(0.4)

    th = threading.Thread(target=mon, daemon=True)
    th.start()
    t0 = time.time()
    model = WhisperModel(model_path, device=device, compute_type=compute)
    print(f"WHISPER_LOADED {time.time() - t0:.1f}s base_vram={base[0]}MiB", flush=True)
    t1 = time.time()
    initial_prompt = "以下是普通话的句子，请用简体中文转写。" if language.lower().startswith("zh") else None
    segments, info = model.transcribe(
        waveform,
        language=language or None,
        beam_size=beam,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=300),
        initial_prompt=initial_prompt,
        condition_on_previous_text=True,
    )
    lines = []
    for s in segments:
        lines.append(f"[{s.start:.1f}-{s.end:.1f}] {s.text.strip()}")
    dt = time.time() - t1
    stop.set()
    th.join(timeout=2)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"WHISPER_DONE transcribe={dt:.1f}s segments={len(lines)} peak_vram={peak[0]}MiB", flush=True)
    sz = os.path.getsize(args.audio)
    if dt > 0:
        print(f"REALTIME_X {(sz / 2 / 16000) / dt:.1f}", flush=True)


if __name__ == "__main__":
    main()
