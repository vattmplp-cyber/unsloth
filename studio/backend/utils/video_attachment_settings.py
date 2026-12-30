# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0
"""Persistent defaults for video attachment frame extraction."""

from __future__ import annotations

from copy import deepcopy
import math
from typing import Any

SETTING_KEY = "video_attachment_frame_extraction"
DEFAULTS: dict[str, Any] = {
    "enabled": True,
    "sampling_mode": "evenly_spaced",
    "interval_sec": 2.0,
    "fps": 0.5,
    "max_frames": 10,
    "inspect_max_frames": 16,
    "start_sec": 0.0,
    "max_duration_sec": None,
    "width": 768,
    "image_format": "jpeg",
    "quality": 85,
    "timestamps": True,
    "ffmpeg_path": "",
    "audio_transcription": False,
}
_WIDTHS = {384, 512, 768, 1024, 1280, "original"}
_MODES = {"evenly_spaced", "interval", "fps"}
_FORMATS = {"jpeg", "png", "webp"}


def normalize_video_attachment_settings(value: object) -> dict[str, Any]:
    incoming = value if isinstance(value, dict) else {}
    out = deepcopy(DEFAULTS)
    if isinstance(incoming.get("enabled"), bool):
        out["enabled"] = incoming["enabled"]
    mode = incoming.get("sampling_mode")
    if isinstance(mode, str) and mode in _MODES:
        out["sampling_mode"] = mode
    for key, low, high in (("interval_sec", 0.2, 60.0), ("fps", 0.1, 5.0)):
        raw = incoming.get(key, out[key])
        if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(float(raw)):
            out[key] = round(min(high, max(low, float(raw))), 3)
    for key, low, high in (("max_frames", 1, 120), ("inspect_max_frames", 1, 16)):
        raw = incoming.get(key, out[key])
        if isinstance(raw, int) and not isinstance(raw, bool):
            out[key] = min(high, max(low, raw))
    for key in ("start_sec", "max_duration_sec"):
        raw = incoming.get(key, out[key])
        if raw is None or raw == "":
            out[key] = None if key == "max_duration_sec" else 0.0
        elif isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(float(raw)):
            out[key] = round(min(86400.0, max(0.0, float(raw))), 3)
    width = incoming.get("width")
    if isinstance(width, (int, str)) and not isinstance(width, bool) and width in _WIDTHS:
        out["width"] = width
    image_format = incoming.get("image_format")
    if isinstance(image_format, str) and image_format in _FORMATS:
        out["image_format"] = image_format
    quality = incoming.get("quality")
    if isinstance(quality, int) and not isinstance(quality, bool):
        out["quality"] = min(100, max(50, quality))
    for key in ("timestamps", "audio_transcription"):
        if isinstance(incoming.get(key), bool):
            out[key] = incoming[key]
    path = incoming.get("ffmpeg_path")
    if isinstance(path, str):
        out["ffmpeg_path"] = path.strip()[:1024]
    return out


def get_video_attachment_settings() -> dict[str, Any]:
    from storage.studio_db import get_app_setting
    return normalize_video_attachment_settings(get_app_setting(SETTING_KEY, None))


def set_video_attachment_settings(value: object) -> dict[str, Any]:
    from storage.studio_db import upsert_app_settings
    normalized = normalize_video_attachment_settings(value)
    upsert_app_settings({SETTING_KEY: normalized})
    return normalized
