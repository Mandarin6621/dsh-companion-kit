# -*- coding: utf-8 -*-
"""watch-together 管线共用配置加载器。

优先级（高 → 低）：命令行参数 > 环境变量 > config.json > 内置默认值。

config.json 默认放在本目录（仓库不包含它，.gitignore 已忽略）；
也可以用环境变量 WATCH_TOGETHER_CONFIG 或各脚本的 --config 指向别的 JSON。
首次使用请复制 config.example.json 为 config.json，填好本机的模型目录等路径。
"""
from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONFIG_ENV = "WATCH_TOGETHER_CONFIG"

# 配置项 -> (默认值, 对应环境变量)
# 相对路径一律以 pipeline 目录（本文件所在目录）为基准解析。
SCHEMA = {
    "python": ("", "WATCH_PYTHON"),
    "ffmpeg": ("ffmpeg", "WATCH_FFMPEG"),
    "fetch_python": ("", "WATCH_FETCH_PYTHON"),
    "browser_profile": ("", "WATCH_BROWSER_PROFILE"),
    "fetch_headless": (True, "WATCH_FETCH_HEADLESS"),
    "vlm_model": ("", "WATCH_VLM_MODEL"),
    "asr_model": ("", "WATCH_ASR_MODEL"),
    "work_dir": ("", "WATCH_WORK_DIR"),
    "busy_mib": (2300, "WATCH_BUSY_MIB"),
    "asr_device": ("cpu", "WATCH_ASR_DEVICE"),
    "asr_compute": ("int8", "WATCH_ASR_COMPUTE"),
    "asr_language": ("zh", "WATCH_ASR_LANGUAGE"),
    "asr_beam": (5, "WATCH_ASR_BEAM"),
    "vlm_chunk": (12, "WATCH_VLM_CHUNK"),
    "vlm_slice": (1, "WATCH_VLM_SLICE"),
    "vlm_max_new_tokens": (700, "WATCH_VLM_MAX_NEW_TOKENS"),
    "vlm_device": ("cuda:0", "WATCH_VLM_DEVICE"),
    "vlm_dtype": ("bfloat16", "WATCH_VLM_DTYPE"),
    "vlm_attn_implementation": ("sdpa", "WATCH_VLM_ATTN_IMPLEMENTATION"),
}


class ConfigError(RuntimeError):
    """配置缺失或无效。"""


def _coerce(key: str, value):
    default = SCHEMA[key][0]
    if isinstance(default, bool):
        if isinstance(value, bool):
            return value
        text = str(value).strip().lower()
        if text in {"1", "true", "yes", "on", "y"}:
            return True
        if text in {"0", "false", "no", "off", "n"}:
            return False
        raise ConfigError(f"配置项 {key} 需要布尔值（true/false），收到：{value!r}")
    if isinstance(default, int):
        try:
            return int(value)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"配置项 {key} 需要整数，收到：{value!r}") from exc
    if isinstance(default, float):
        try:
            return float(value)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"配置项 {key} 需要数字，收到：{value!r}") from exc
    return "" if value is None else str(value).strip()


def load_config(path=None, overrides=None):
    """读取并合并配置，返回普通 dict（键见 SCHEMA）。"""
    env_path = os.environ.get(CONFIG_ENV, "").strip()
    if path:
        cfg_path = Path(path).expanduser()
    elif env_path:
        cfg_path = Path(env_path).expanduser()
    else:
        cfg_path = HERE / "config.json"

    data = {}
    used = ""
    if cfg_path.exists():
        try:
            with open(cfg_path, "r", encoding="utf-8-sig") as f:
                data = json.load(f)
        except Exception as exc:
            raise ConfigError(f"无法读取配置文件 {cfg_path}：{exc}") from exc
        if not isinstance(data, dict):
            raise ConfigError(f"配置文件顶层必须是 JSON 对象：{cfg_path}")
        used = str(cfg_path)
    elif path or env_path:
        raise ConfigError(f"找不到配置文件：{cfg_path}")

    unknown = sorted(k for k in data if k not in SCHEMA)
    if unknown:
        print("[config] 忽略未知配置项：" + ", ".join(unknown), file=sys.stderr)

    cfg = {"_config_file": used}
    for key, (default, env_name) in SCHEMA.items():
        raw = data.get(key, default)
        env_value = os.environ.get(env_name)
        if env_value not in (None, ""):
            raw = env_value
        if overrides and overrides.get(key) is not None:
            raw = overrides[key]
        cfg[key] = _coerce(key, raw)
    return cfg


def _env_hint(key):
    spec = SCHEMA.get(key)
    return spec[1] if spec else key


def require_text(cfg, key):
    """取一个必填的字符串配置项；空值或示例占位符都报错。"""
    raw = cfg.get(key, "")
    if not isinstance(raw, str) or not raw.strip():
        raise ConfigError(
            f"配置项 {key} 未填写：请复制 config.example.json 为 config.json 并修改，"
            f"或设置环境变量 {_env_hint(key)}。"
        )
    value = raw.strip()
    if "<本机路径>" in value or (value.startswith("<") and value.endswith(">")):
        raise ConfigError(f"配置项 {key} 还是示例占位符（{value}）：请改成你本机的真实路径。")
    return value


def config_path(value):
    """把配置里的路径解析成绝对路径：~ 展开；相对路径以 pipeline 目录为基准。"""
    p = Path(str(value)).expanduser()
    if not p.is_absolute():
        p = HERE / p
    return p.resolve()


def check_model_dir(path, label):
    p = Path(str(path)).expanduser()
    if not p.is_absolute():
        p = HERE / p
    p = p.resolve()
    if not p.is_dir():
        raise ConfigError(
            f"{label} 指向的模型目录不存在：{p}\n"
            "  模型权重不随仓库分发：请先按 README 自行获取，再把配置指向它。"
        )
    return str(p)


def require_model_dir(cfg, key):
    return check_model_dir(require_text(cfg, key), key)


def work_dir_of(cfg):
    """工作目录：配置 work_dir 为空时用 pipeline/work；不存在则创建。"""
    raw = (cfg.get("work_dir") or "").strip()
    if raw:
        p = config_path(require_text(cfg, "work_dir"))
    else:
        p = HERE / "work"
    p.mkdir(parents=True, exist_ok=True)
    return p


def browser_profile_dir(cfg):
    """Playwright 持久化浏览器配置目录；不存在则创建。"""
    raw = (cfg.get("browser_profile") or "").strip()
    if raw:
        p = config_path(require_text(cfg, "browser_profile"))
    else:
        p = work_dir_of(cfg) / "browser-profile"
    p.mkdir(parents=True, exist_ok=True)
    return p


def resolve_executable(cfg, key, fallback=None):
    """把配置项解析成可执行文件：支持绝对/相对路径或 PATH 里的命令名。"""
    raw = (cfg.get(key) or "").strip()
    if not raw:
        if fallback:
            return fallback
        raise ConfigError(f"配置项 {key} 未填写，也找不到默认值。")
    p = Path(raw).expanduser()
    candidates = []
    if p.is_absolute():
        candidates.append(p)
    else:
        candidates.append(HERE / p)
        candidates.append(p)
    for cand in candidates:
        if cand.is_file():
            return str(cand.resolve())
    found = shutil.which(raw)
    if found:
        return found
    raise ConfigError(
        f"找不到 {key} 指向的可执行文件：{raw}\n"
        f"  请在 config.json / 环境变量 {_env_hint(key)} 里填写正确的路径，或确保它在 PATH 中。"
    )
