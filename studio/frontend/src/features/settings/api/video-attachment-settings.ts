// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0
import { authFetch } from "@/features/auth";
import { readFastApiError } from "@/lib/format-fastapi-error";

export type VideoAttachmentSettings = {
  enabled: boolean;
  sampling_mode: "evenly_spaced" | "interval" | "fps";
  interval_sec: number;
  fps: number;
  max_frames: number;
  inspect_max_frames: number;
  start_sec: number;
  max_duration_sec: number | null;
  width: 384 | 512 | 768 | 1024 | 1280 | "original";
  image_format: "jpeg" | "png" | "webp";
  quality: number;
  timestamps: boolean;
  ffmpeg_path: string;
  audio_transcription: boolean;
};

const URL = "/api/settings/video-attachments";

export async function loadVideoAttachmentSettings(): Promise<VideoAttachmentSettings> {
  const response = await authFetch(URL);
  if (!response.ok) throw new Error(await readFastApiError(response, "Could not load video attachment settings."));
  return response.json();
}

export async function saveVideoAttachmentSettings(value: VideoAttachmentSettings): Promise<VideoAttachmentSettings> {
  const response = await authFetch(URL, {
    method: "PUT",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error(await readFastApiError(response, "Could not save video attachment settings."));
  return response.json();
}
