# SPDX-License-Identifier: AGPL-3.0-only
from core.inference.video_frame_extraction import INSPECT_VIDEO_TOOL
from core.inference.video_frame_tool_handoff import inspect_video_user_message


def test_inspect_video_is_one_tool_with_a_hard_cap():
    fn = INSPECT_VIDEO_TOOL["function"]
    assert fn["name"] == "inspect_video"
    assert fn["parameters"]["properties"]["max_frames"]["maximum"] == 16
    assert fn["parameters"]["properties"]["format"]["enum"] == ["jpeg", "png"]


def test_inspect_video_frames_are_detached_as_a_user_image_turn():
    message = inspect_video_user_message({
        "note": "3 selected frames",
        "frames": [
            {"data": "QUJD", "mime_type": "image/png", "label": "[Frame 1/1 @ 00:02.0]"}
        ],
    })
    assert message["role"] == "user"
    assert message["content"][0]["type"] == "text"
    image = next(part for part in message["content"] if part["type"] == "image_url")
    assert image["image_url"]["url"] == "data:image/png;base64,QUJD"
