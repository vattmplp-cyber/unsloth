# SPDX-License-Identifier: AGPL-3.0-only
from utils.video_attachment_settings import (
    DEFAULTS,
    normalize_video_attachment_settings,
    get_video_attachment_settings,
    set_video_attachment_settings,
)


def test_defaults_enable_evenly_spaced_video_frames():
    value = normalize_video_attachment_settings({})
    assert value == DEFAULTS
    assert value["enabled"] is True
    assert value["sampling_mode"] == "evenly_spaced"
    assert value["max_frames"] == 10
    assert value["inspect_max_frames"] == 16


def test_invalid_unhashable_and_nonfinite_values_fall_back_safely():
    value = normalize_video_attachment_settings({
        "sampling_mode": [],
        "width": [],
        "image_format": [],
        "interval_sec": float("nan"),
        "start_sec": float("inf"),
    })
    assert value["sampling_mode"] == "evenly_spaced"
    assert value["width"] == 768
    assert value["image_format"] == "jpeg"
    assert value["interval_sec"] == 2.0
    assert value["start_sec"] == 0.0


def test_values_are_clamped_and_unknown_modes_are_ignored():
    value = normalize_video_attachment_settings({
        "interval_sec": 0.01, "fps": 99, "max_frames": 999,
        "inspect_max_frames": 120, "quality": 5, "width": 999,
        "image_format": "gif", "sampling_mode": "scene-change",
    })
    assert value["interval_sec"] == 0.2
    assert value["fps"] == 5
    assert value["max_frames"] == 120
    assert value["inspect_max_frames"] == 16
    assert value["quality"] == 85
    assert value["width"] == 768
    assert value["image_format"] == "jpeg"
    assert value["sampling_mode"] == "evenly_spaced"


def test_persisted_settings_round_trip():
    stored = set_video_attachment_settings({"enabled": False, "max_frames": 8, "quality": 92})
    assert stored["enabled"] is False
    assert get_video_attachment_settings()["max_frames"] == 8
    assert get_video_attachment_settings()["quality"] == 92
