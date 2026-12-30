# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0
"""Bounded, chat-scoped video frame extraction for OpenAI-compatible vision chats."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path

from loggers import get_logger
from utils.video_attachment_settings import get_video_attachment_settings, normalize_video_attachment_settings

logger = get_logger(__name__)
MAX_VIDEO_BYTES = 256 * 1024 * 1024
MAX_FRAME_COUNT = 120
MAX_FRAME_PAYLOAD_CHARS = 128 * 1024 * 1024
CACHE_TTL_S = 600
FRAME_CACHE_MAX_BYTES = 128 * 1024 * 1024
VIDEO_REGISTRY_MAX_BYTES = 512 * 1024 * 1024
PENDING_TOOL_MAX_BYTES = 128 * 1024 * 1024
REGISTRY_TTL_S = 3600
_FRAME_CACHE = OrderedDict()
_VIDEO_REGISTRY = OrderedDict()
_PENDING_TOOL_FRAMES = {}
_LOCK = threading.RLock()
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_TOOL_FRAME_SENTINEL = "__UNSLOTH_VIDEO_FRAMES__:"


class VideoFrameExtractionError(RuntimeError):
    """An explicit user-facing error; videos are never silently omitted."""


def format_timestamp(seconds: float) -> str:
    value = max(0.0, float(seconds))
    hours = int(value // 3600)
    minutes = int((value % 3600) // 60)
    whole = int(value % 60)
    millis = int(round((value - math.floor(value)) * 1000))
    if millis == 1000:
        whole += 1
        millis = 0
    if whole == 60:
        minutes += 1
        whole = 0
    if minutes == 60:
        hours += 1
        minutes = 0
    return f"{hours:02d}:{minutes:02d}:{whole:02d}.{millis:03d}"


def _video_bytes(value: str) -> bytes:
    raw = value.split(",", 1)[1] if value.lower().startswith("data:") and "," in value else value
    try:
        data = base64.b64decode(raw, validate=True)
    except Exception as exc:
        raise VideoFrameExtractionError("The attached video data is invalid or incomplete.") from exc
    if not data or len(data) > MAX_VIDEO_BYTES:
        raise VideoFrameExtractionError("The attached video is empty or exceeds the 256 MB limit.")
    return data


def _tool_paths(custom_path: str = "") -> tuple[str, str]:
    custom_path = (custom_path or "").strip().strip('"')
    names = ("ffmpeg.exe", "ffprobe.exe") if os.name == "nt" else ("ffmpeg", "ffprobe")
    if custom_path:
        path = Path(custom_path).expanduser()
        if path.is_dir():
            ffmpeg, ffprobe = str(path / names[0]), str(path / names[1])
        else:
            ffmpeg, ffprobe = str(path), str(path.with_name(names[1]))
    else:
        ffmpeg = shutil.which(names[0]) or shutil.which("ffmpeg")
        ffprobe = shutil.which(names[1]) or shutil.which("ffprobe")
    if not ffmpeg or not ffprobe or not Path(ffmpeg).is_file() or not Path(ffprobe).is_file():
        raise VideoFrameExtractionError(
            "Video frame extraction needs both ffmpeg and ffprobe. Install FFmpeg or set its path in Settings → Chat → Video attachments."
        )
    return ffmpeg, ffprobe


def probe_video(path: str | Path, ffprobe: str, timeout: int = 30) -> dict:
    try:
        result = subprocess.run(
            [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
            capture_output=True, text=True, timeout=timeout, check=True,
        )
        payload = json.loads(result.stdout or "{}")
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise VideoFrameExtractionError(f"ffprobe could not read this video: {exc}") from exc
    streams = payload.get("streams") or []
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), None)
    if not isinstance(video, dict):
        raise VideoFrameExtractionError("ffprobe found no video stream in the attachment.")
    duration = video.get("duration") or (payload.get("format") or {}).get("duration")
    try:
        duration, width, height = float(duration), int(video["width"]), int(video["height"])
    except (TypeError, ValueError, KeyError):
        raise VideoFrameExtractionError("ffprobe returned incomplete dimensions or duration.") from None
    if not math.isfinite(duration) or duration <= 0 or width <= 0 or height <= 0:
        raise VideoFrameExtractionError("The attachment has invalid video duration or dimensions.")
    return {
        "duration": duration, "width": width, "height": height,
        "has_audio": any(stream.get("codec_type") == "audio" for stream in streams),
    }


def _sampling_times(duration: float, mode: str, interval_sec: float, fps: float,
                    max_frames: int, start_sec: float = 0.0, end_sec: float | None = None) -> list[float]:
    start = min(max(0.0, start_sec), duration)
    end = min(duration, end_sec if end_sec is not None else duration)
    if end <= start:
        raise VideoFrameExtractionError("The selected video time range is empty.")
    limit = min(MAX_FRAME_COUNT, max(1, int(max_frames)))
    span = end - start
    if mode == "evenly_spaced":
        # Fill the configured frame budget and distribute it across the entire clip, including Shorts.
        return [start + span * (index + 0.5) / limit for index in range(limit)]
    step = max(0.2, interval_sec) if mode == "interval" else 1.0 / min(5.0, max(0.1, fps))
    times, cursor = [], start
    while cursor < end and len(times) < limit:
        times.append(cursor)
        cursor += step
    return times or [start]


def crop_filter(crop: str = "full", crop_box: dict | None = None) -> str | None:
    if crop_box:
        try:
            x, y, w, h = (float(crop_box[key]) for key in ("x", "y", "w", "h"))
        except (KeyError, TypeError, ValueError):
            raise VideoFrameExtractionError("crop_box requires normalized x, y, w and h values.") from None
        if not all(math.isfinite(v) for v in (x, y, w, h)) or x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > 1 or y + h > 1:
            raise VideoFrameExtractionError("crop_box coordinates must fit within the normalized 0..1 frame.")
        return f"crop=w=iw*{w:.6f}:h=ih*{h:.6f}:x=iw*{x:.6f}:y=ih*{y:.6f}"
    presets = {
        "top": "crop=w=iw:h=ih*0.55:x=0:y=0",
        "center": "crop=w=iw:h=ih*0.55:x=0:y=ih*0.225",
        "bottom": "crop=w=iw:h=ih*0.55:x=0:y=ih*0.45",
    }
    if crop == "full":
        return None
    if not isinstance(crop, str) or crop not in presets:
        raise VideoFrameExtractionError("crop must be full, top, center or bottom.")
    return presets[crop]


def _filters(width: int | str, crop: str, crop_box: dict | None) -> str:
    chain = []
    crop_value = crop_filter(crop, crop_box)
    if crop_value:
        chain.append(crop_value)
    if width != "original":
        try:
            maximum = int(width)
        except (TypeError, ValueError):
            raise VideoFrameExtractionError("Unsupported frame width.") from None
        if maximum not in {384, 512, 768, 1024, 1280}:
            raise VideoFrameExtractionError("Unsupported frame width.")
        chain.append(f"scale=w='min({maximum},iw)':h=-2:flags=lanczos")
    return ",".join(chain)


def _run_frame(ffmpeg: str, video: Path, output: Path, timestamp: float,
               filters: str, image_format: str, quality: int) -> None:
    args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-ss", f"{timestamp:.6f}",
            "-i", str(video), "-frames:v", "1", "-an"]
    if filters:
        args.extend(["-vf", filters])
    if image_format == "jpeg":
        args.extend(["-q:v", str(min(31, max(2, round(31 - (quality - 50) * 0.58))))])
    elif image_format == "webp":
        args.extend(["-quality", str(quality)])
    args.extend(["-y", str(output)])
    try:
        subprocess.run(args, capture_output=True, text=True, timeout=90, check=True)
    except (OSError, subprocess.SubprocessError) as exc:
        detail = getattr(exc, "stderr", None) or str(exc)
        raise VideoFrameExtractionError(
            f"ffmpeg failed at {format_timestamp(timestamp)}: {str(detail)[:500]}"
        ) from exc
    if not output.is_file() or output.stat().st_size == 0:
        raise VideoFrameExtractionError(f"ffmpeg produced no frame at {format_timestamp(timestamp)}.")


def _transcribe_audio(ffmpeg: str, video: Path, start: float, end: float) -> str:
    audio = video.with_name("audio.wav")
    try:
        subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-ss", f"{start:.3f}", "-i", str(video),
             "-t", f"{max(0.1, end-start):.3f}", "-vn", "-ac", "1", "-ar", "16000", "-y", str(audio)],
            capture_output=True, text=True, timeout=180, check=True,
        )
        from faster_whisper import WhisperModel
        model = WhisperModel("base", device="cpu", compute_type="int8")
        segments, _ = model.transcribe(str(audio), vad_filter=True)
        return " ".join(segment.text.strip() for segment in segments if segment.text.strip()).strip()
    except ImportError:
        return "[Audio transcription skipped: faster-whisper is not installed.]"
    except Exception as exc:
        logger.info("Video audio transcription unavailable: %s", exc)
        return f"[Audio transcription skipped: {exc}]"
    finally:
        try:
            audio.unlink(missing_ok=True)
        except OSError:
            pass


def _cache_get(key: tuple) -> dict | None:
    now = time.monotonic()
    with _LOCK:
        for cache_key, (created, _, _) in list(_FRAME_CACHE.items()):
            if now - created > CACHE_TTL_S:
                _FRAME_CACHE.pop(cache_key, None)
        cached = _FRAME_CACHE.get(key)
        if cached is None:
            return None
        _FRAME_CACHE.move_to_end(key)
        return json.loads(json.dumps(cached[1]))


def _cache_put(key: tuple, result: dict) -> None:
    size = sum(len(frame.get("data", "")) for frame in result.get("frames", []))
    if size > FRAME_CACHE_MAX_BYTES:
        return
    with _LOCK:
        _FRAME_CACHE[key] = (time.monotonic(), result, size)
        _FRAME_CACHE.move_to_end(key)
        while len(_FRAME_CACHE) > 64 or sum(item[2] for item in _FRAME_CACHE.values()) > FRAME_CACHE_MAX_BYTES:
            _FRAME_CACHE.popitem(last=False)


def register_video_attachment(thread_id: str | None, video_id: str, video_base64: str) -> None:
    if not thread_id or not _VIDEO_ID_RE.fullmatch(str(video_id)):
        raise VideoFrameExtractionError("This video is not associated with an active chat.")
    data = _video_bytes(video_base64)
    with _LOCK:
        now = time.monotonic()
        for key, (created, _, _) in list(_VIDEO_REGISTRY.items()):
            if now - created > REGISTRY_TTL_S:
                _VIDEO_REGISTRY.pop(key, None)
        key = (str(thread_id), str(video_id))
        _VIDEO_REGISTRY[key] = (now, data, hashlib.sha256(data).hexdigest())
        _VIDEO_REGISTRY.move_to_end(key)
        while (
            len(_VIDEO_REGISTRY) > 64
            or sum(len(item[1]) for item in _VIDEO_REGISTRY.values()) > VIDEO_REGISTRY_MAX_BYTES
        ):
            _VIDEO_REGISTRY.popitem(last=False)


def _get_registered_video(thread_id: str | None, video_id: str | None = None) -> tuple[str, bytes, str]:
    if not thread_id:
        raise VideoFrameExtractionError("No active chat is associated with this video.")
    with _LOCK:
        now, candidates = time.monotonic(), []
        for (owner, identifier), (created, data, digest) in list(_VIDEO_REGISTRY.items()):
            if now - created > REGISTRY_TTL_S:
                _VIDEO_REGISTRY.pop((owner, identifier), None)
            elif owner == str(thread_id) and (video_id is None or identifier == str(video_id)):
                candidates.append((created, identifier, data, digest))
        if not candidates:
            raise VideoFrameExtractionError("That video is no longer available in this chat. Attach it again.")
        _, identifier, data, digest = max(candidates, key=lambda item: item[0])
        return identifier, data, digest


def probe_video_attachment(video_base64: str, video_id: str, ffmpeg_path: str = "") -> dict:
    data = _video_bytes(video_base64)
    ffmpeg, ffprobe = _tool_paths(ffmpeg_path)
    with tempfile.TemporaryDirectory(prefix="unsloth-video-probe-") as tmp:
        source = Path(tmp) / "source.mp4"
        source.write_bytes(data)
        meta = probe_video(source, ffprobe)
    meta["video_id"] = video_id
    return meta


def extract_video_frames(video_base64: str, *, video_id: str, settings: dict | None = None,
                         overrides: dict | None = None, transcribe_audio: bool = False) -> dict:
    prefs = normalize_video_attachment_settings(settings if settings is not None else get_video_attachment_settings())
    options = dict(prefs)
    options.update(overrides or {})
    mode = options.get("mode", options.get("sampling_mode", prefs["sampling_mode"]))
    if mode not in {"evenly_spaced", "interval", "fps"}:
        raise VideoFrameExtractionError("Unsupported video sampling mode.")
    interval = float(options.get("interval_sec", prefs["interval_sec"]))
    fps = float(options.get("fps", prefs["fps"]))
    max_frames = min(MAX_FRAME_COUNT, max(1, int(options.get("max_frames", prefs["max_frames"]))))
    if overrides and overrides.get("_inspect"):
        max_frames = min(max_frames, prefs["inspect_max_frames"])
    width = options.get("width", prefs["width"])
    image_format = str(options.get("format", options.get("image_format", prefs["image_format"]))).lower()
    if image_format not in {"jpeg", "png", "webp"}:
        raise VideoFrameExtractionError("Image format must be JPEG, PNG or WebP.")
    quality = min(100, max(50, int(options.get("quality", prefs["quality"]))))
    crop, crop_box = options.get("crop", "full"), options.get("crop_box")
    start = max(0.0, float(options.get("start_sec", prefs["start_sec"] or 0.0)))
    end_option = options.get("end_sec")
    if end_option is not None:
        end = max(start, float(end_option))
    elif options.get("max_duration_sec") is not None:
        end = start + max(0.0, float(options["max_duration_sec"]))
    else:
        end = start + float(prefs["max_duration_sec"]) if prefs.get("max_duration_sec") is not None and not overrides else None
    data = _video_bytes(video_base64)
    digest = hashlib.sha256(data).hexdigest()
    do_transcribe = bool(transcribe_audio)
    cache_key = (
        video_id, digest, mode, round(interval, 3), round(fps, 3), max_frames,
        start, end, width, image_format, quality, crop, json.dumps(crop_box, sort_keys=True),
        bool(options.get("timestamps", prefs["timestamps"])), do_transcribe,
    )
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    ffmpeg, ffprobe = _tool_paths(prefs["ffmpeg_path"])
    with tempfile.TemporaryDirectory(prefix="unsloth-video-frames-") as tmp:
        root = Path(tmp)
        source = root / "source.mp4"
        source.write_bytes(data)
        meta = probe_video(source, ffprobe)
        end = min(meta["duration"], end if end is not None else meta["duration"])
        if end <= start:
            raise VideoFrameExtractionError("The configured video time range is outside the clip duration.")
        times = _sampling_times(meta["duration"], mode, interval, fps, max_frames, start, end)
        vf = _filters(width, crop, crop_box)
        mime = {"jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[image_format]
        frames = []
        total_frame_chars = 0
        ext = "jpg" if image_format == "jpeg" else image_format
        for index, timestamp in enumerate(times, 1):
            output = root / f"frame-{index:03d}.{ext}"
            _run_frame(ffmpeg, source, output, timestamp, vf, image_format, quality)
            encoded_frame = base64.b64encode(output.read_bytes()).decode("ascii")
            total_frame_chars += len(encoded_frame)
            if total_frame_chars > MAX_FRAME_PAYLOAD_CHARS:
                raise VideoFrameExtractionError(
                    "Extracted frames exceed the 128 MB request budget. Reduce max frames, resolution, or choose JPEG."
                )
            frames.append({
                "data": encoded_frame,
                "mime_type": mime,
                "timestamp": timestamp,
                "label": f"[Frame {index}/{len(times)} @ {format_timestamp(timestamp)}]",
            })
        result = {
            "video_id": video_id, "metadata": meta, "frames": frames,
            "start_sec": start, "end_sec": end, "width": width,
            "format": image_format, "quality": quality,
            "transcript": _transcribe_audio(ffmpeg, source, start, end) if do_transcribe and meta["has_audio"] else "",
        }
    _cache_put(cache_key, result)
    return result


def automatic_video_message_parts(video_base64: str, video_id: str, settings: dict) -> tuple[list[dict], str]:
    result = extract_video_frames(
        video_base64, video_id=video_id, settings=settings,
        transcribe_audio=bool(settings.get("audio_transcription")),
    )
    meta, width = result["metadata"], result["width"]
    width_label = "Original" if width == "original" else f"{width}px"
    note = (
        f"[Attached video: id={video_id}, duration={meta['duration']:.2f}s, "
        f"{meta['width']}x{meta['height']}, audio={'yes' if meta['has_audio'] else 'no'}. "
        f"Showing {len(result['frames'])} frames ({width_label} {result['format'].upper()}). "
        "If inspect_video is available, call it to zoom into a time range, use higher resolution/PNG, "
        "crop top/center/bottom, or transcribe audio.]"
    )
    parts: list[dict] = [{"type": "text", "text": note}]
    for frame in result["frames"]:
        if settings.get("timestamps", True):
            parts.append({"type": "text", "text": frame["label"]})
        parts.append({"type": "image_url", "image_url": {"url": f"data:{frame['mime_type']};base64,{frame['data']}"}})
    if result.get("transcript"):
        parts.append({"type": "text", "text": "[Audio transcript]\n" + result["transcript"][:12000]})
    return parts, note


def run_inspect_video_tool(arguments: dict, *, thread_id: str | None) -> str:
    args = arguments if isinstance(arguments, dict) else {}
    video_id, data, _ = _get_registered_video(thread_id, args.get("video_id"))
    prefs = get_video_attachment_settings()
    try:
        requested = int(args.get("max_frames", prefs["inspect_max_frames"]))
    except (TypeError, ValueError):
        requested = prefs["inspect_max_frames"]
    default_width = prefs["width"]
    if default_width not in {512, 768, 1024, 1280, "original"}:
        default_width = 768
    overrides = {
        "mode": args.get("mode", prefs["sampling_mode"]),
        "interval_sec": args.get("interval_sec", prefs["interval_sec"]),
        "fps": args.get("fps", prefs["fps"]),
        "max_frames": min(prefs["inspect_max_frames"], max(1, requested)),
        "_inspect": True,
        "start_sec": args.get("start_sec", prefs["start_sec"]),
        "end_sec": args.get("end_sec"),
        "width": args.get("width", default_width),
        "format": args.get("format", "jpeg"),
        "quality": prefs["quality"],
        "crop": args.get("crop", "full"),
    }
    transcribe = args.get("transcribe_audio") is True
    try:
        result = extract_video_frames(
            base64.b64encode(data).decode("ascii"), video_id=video_id,
            settings=prefs, overrides=overrides, transcribe_audio=transcribe,
        )
    except (VideoFrameExtractionError, ValueError, TypeError) as exc:
        return f"inspect_video failed: {exc}"
    meta = result["metadata"]
    note = (
        f"Inspected video {video_id}: {len(result['frames'])} frames, "
        f"{meta['duration']:.2f}s, {meta['width']}x{meta['height']}, "
        f"{result['width']}px {result['format'].upper()}, "
        f"{format_timestamp(result['start_sec'])}–{format_timestamp(result['end_sec'])}."
    )
    if result.get("transcript"):
        note += "\nAudio transcript: " + result["transcript"][:12000]
    if transcribe and meta["has_audio"] and not result.get("transcript"):
        note += "\n[Audio transcription skipped. Install faster-whisper to enable it.]"
    token = secrets.token_urlsafe(18)
    payload_size = sum(len(frame.get("data", "")) for frame in result["frames"])
    if payload_size > PENDING_TOOL_MAX_BYTES:
        return note + "\nFrames were not returned because this selection exceeds the safe image payload limit. Reduce width or max_frames and retry."
    with _LOCK:
        now = time.monotonic()
        for old_token, old_payload in list(_PENDING_TOOL_FRAMES.items()):
            if now - old_payload["created"] > 300:
                _PENDING_TOOL_FRAMES.pop(old_token, None)
        while len(_PENDING_TOOL_FRAMES) >= 8 or (
            sum(item["size"] for item in _PENDING_TOOL_FRAMES.values()) + payload_size > PENDING_TOOL_MAX_BYTES
        ):
            if not _PENDING_TOOL_FRAMES:
                break
            _PENDING_TOOL_FRAMES.pop(next(iter(_PENDING_TOOL_FRAMES)))
        _PENDING_TOOL_FRAMES[token] = {
            "created": now, "frames": result["frames"], "note": note, "size": payload_size,
        }
    return note + "\n" + _TOOL_FRAME_SENTINEL + token


def take_inspect_video_frames(token: str) -> dict | None:
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{12,64}", token):
        return None
    with _LOCK:
        for key, payload in list(_PENDING_TOOL_FRAMES.items()):
            if time.monotonic() - payload["created"] > 300:
                _PENDING_TOOL_FRAMES.pop(key, None)
        return _PENDING_TOOL_FRAMES.pop(token, None)


INSPECT_VIDEO_TOOL = {
    "type": "function",
    "function": {
        "name": "inspect_video",
        "description": (
            "Inspect the video attached in this chat. Use this to zoom into a time range, read small "
            "subtitles/typos (choose PNG), or examine a region (top, center, bottom). The images arrive "
            "in a separate user message immediately after the text tool result. The default is the most "
            "recent clip attached to this chat. You cannot read arbitrary filesystem paths."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "video_id": {"type": "string", "description": "Optional id shown in the attached-video note."},
                "start_sec": {"type": "number", "minimum": 0},
                "end_sec": {"type": "number", "minimum": 0},
                "mode": {"type": "string", "enum": ["evenly_spaced", "interval", "fps"]},
                "interval_sec": {"type": "number", "minimum": 0.2, "maximum": 60},
                "fps": {"type": "number", "minimum": 0.1, "maximum": 5},
                "max_frames": {"type": "integer", "minimum": 1, "maximum": 16},
                "width": {"type": "string", "enum": ["512", "768", "1024", "1280", "original"]},
                "format": {"type": "string", "enum": ["jpeg", "png"]},
                "crop": {"type": "string", "enum": ["full", "top", "center", "bottom"]},
                "transcribe_audio": {"type": "boolean", "default": False},
            },
            "required": [],
        },
    },
}
