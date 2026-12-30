# SPDX-License-Identifier: AGPL-3.0-only
# Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0
"""Tool result handoff for extracted video frames."""

from __future__ import annotations


def inspect_video_user_message(payload: dict) -> dict:
    """Build a detached user image turn; OpenAI-compatible tool-role image support is not assumed."""
    frames = payload.get("frames") if isinstance(payload, dict) else []
    content = [{"type": "text", "text": "Frames returned by inspect_video: " + str(payload.get("note") or "")}]
    for frame in frames or []:
        mime = frame.get("mime_type", "image/jpeg")
        data = frame.get("data", "")
        if not isinstance(data, str) or not data:
            continue
        content.append({"type": "text", "text": str(frame.get("label") or "[Video frame]")})
        content.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}})
    return {"role": "user", "content": content}
