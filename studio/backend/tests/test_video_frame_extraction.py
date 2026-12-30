# SPDX-License-Identifier: AGPL-3.0-only
import base64
import json
import time
from pathlib import Path

import pytest

from core.inference import video_frame_extraction as video


def test_timestamp_crop_and_normalized_crop_box():
    assert video.format_timestamp(4.25) == "00:00:04.250"
    assert video.crop_filter("top") == "crop=w=iw:h=ih*0.55:x=0:y=0"
    assert "y=ih*0.45" in video.crop_filter("bottom")
    assert "w=iw*0.5" in video.crop_filter("full", {"x": 0.25, "y": 0, "w": 0.5, "h": 1})
    with pytest.raises(video.VideoFrameExtractionError):
        video.crop_filter("full", {"x": 0.9, "y": 0, "w": 0.2, "h": 1})


def test_sampling_modes_are_bounded():
    assert video._sampling_times(100, "interval", 2, .5, 3) == [0, 2, 4]
    assert len(video._sampling_times(100, "fps", 2, 2, 5)) == 5
    assert len(video._sampling_times(100, "evenly_spaced", 2, .5, 10)) == 10
    assert len(video._sampling_times(0.8, "evenly_spaced", 2, .5, 10)) == 10


def test_chat_scoped_attachment_registry():
    data = base64.b64encode(b"test clip bytes").decode()
    video.register_video_attachment("thread-A", "clip-1", data)
    assert video._get_registered_video("thread-A", "clip-1")[0] == "clip-1"
    with pytest.raises(video.VideoFrameExtractionError):
        video._get_registered_video("thread-B", "clip-1")


def test_inspect_frame_payload_is_single_use():
    token = "abcdefghijklmno"
    video._PENDING_TOOL_FRAMES[token] = {
        "created": time.monotonic(), "frames": [{"data": "abc"}], "note": "ok"
    }
    assert video.take_inspect_video_frames(token)["note"] == "ok"
    assert video.take_inspect_video_frames(token) is None


def test_ffprobe_metadata_and_ffmpeg_arguments(monkeypatch, tmp_path):
    calls = []
    def fake_run(args, **kwargs):
        calls.append(args)
        if "-show_streams" in args:
            return type("R", (), {"stdout": json.dumps({"streams": [
                {"codec_type": "video", "width": 640, "height": 480, "duration": "2"},
                {"codec_type": "audio"},
            ]}), "stderr": ""})()
        Path(args[-1]).write_bytes(b"frame")
        return type("R", (), {"stdout": "", "stderr": ""})()
    monkeypatch.setattr(video.subprocess, "run", fake_run)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    ffmpeg, ffprobe = bin_dir / "ffmpeg", bin_dir / "ffprobe"
    ffmpeg.write_bytes(b"fixture")
    ffprobe.write_bytes(b"fixture")
    monkeypatch.setattr(video, "_tool_paths", lambda _path="": (str(ffmpeg), str(ffprobe)))
    result = video.extract_video_frames(base64.b64encode(b"clip").decode(), video_id="clip-1",
                                        settings={"max_frames": 2})
    assert result["metadata"]["has_audio"] is True
    assert len(result["frames"]) == 2
    assert calls[0][0] == str(ffprobe)
    assert any("-vf" in args for args in calls[1:])
    # The input and extracted frame both live only inside TemporaryDirectory.
    assert not Path(calls[0][-1]).exists()
    assert not Path(calls[-1][-1]).exists()


def test_missing_ffmpeg_is_never_silent(monkeypatch):
    monkeypatch.setattr(video.shutil, "which", lambda _name: None)
    with pytest.raises(video.VideoFrameExtractionError, match="ffmpeg and ffprobe"):
        video._tool_paths("")


def test_inspect_video_schema_is_a_single_tool_with_a_hard_cap():
    fn = video.INSPECT_VIDEO_TOOL["function"]
    assert fn["name"] == "inspect_video"
    props = fn["parameters"]["properties"]
    assert props["max_frames"]["maximum"] == 16
    assert props["format"]["enum"] == ["jpeg", "png"]
