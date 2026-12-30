// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { useEffect, useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { SettingsRow } from "./settings-row";
import { SettingsSection } from "./settings-section";
import {
  loadVideoAttachmentSettings,
  saveVideoAttachmentSettings,
  type VideoAttachmentSettings,
} from "../api/video-attachment-settings";

const DEFAULTS: VideoAttachmentSettings = {
  enabled: true,
  sampling_mode: "evenly_spaced",
  interval_sec: 2,
  fps: 0.5,
  max_frames: 10,
  inspect_max_frames: 16,
  start_sec: 0,
  max_duration_sec: null,
  width: 768,
  image_format: "jpeg",
  quality: 85,
  timestamps: true,
  ffmpeg_path: "",
  audio_transcription: false,
};

export function VideoAttachmentSettingsSection() {
  const [value, setValue] = useState<VideoAttachmentSettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    void loadVideoAttachmentSettings()
      .then((settings) => {
        if (!cancelled) setValue(settings);
      })
      .catch((reason) => {
        if (!cancelled) {
          setError(String(reason instanceof Error ? reason.message : reason));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = async (patch: Partial<VideoAttachmentSettings>) => {
    const next = { ...value, ...patch };
    setValue(next);
    setSaving(true);
    setError("");
    try {
      setValue(await saveVideoAttachmentSettings(next));
    } catch (reason) {
      setError(String(reason instanceof Error ? reason.message : reason));
    } finally {
      setSaving(false);
    }
  };

  const summary = useMemo(() => {
    const width = value.width === "original" ? "Original" : `${value.width}px`;
    return `~${value.max_frames} frames • ${width} ${value.image_format.toUpperCase()} q${value.quality}`;
  }, [value]);

  const disabled = loading || saving;

  return (
    <SettingsSection
      title="Video attachments (Frame extraction)"
      description="Extract timestamped frames for custom OpenAI-compatible vision endpoints."
    >
      <SettingsRow
        label="Enable automatic frame extraction"
        description="Automatically convert attached videos into image_url frames for custom Chat Completions vision endpoints."
      >
        <Switch
          checked={value.enabled}
          disabled={disabled}
          onCheckedChange={(enabled) => void update({ enabled })}
        />
      </SettingsRow>

      <SettingsRow
        label="Sampling mode"
        description="Evenly spaced covers the whole clip; interval and FPS sample at a fixed rate."
      >
        <Select
          value={value.sampling_mode}
          disabled={disabled}
          onValueChange={(sampling_mode) =>
            void update({
              sampling_mode: sampling_mode as VideoAttachmentSettings["sampling_mode"],
            })
          }
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="evenly_spaced">Evenly spaced</SelectItem>
            <SelectItem value="interval">Interval (every N sec)</SelectItem>
            <SelectItem value="fps">FPS</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>

      {value.sampling_mode === "interval" ? (
        <SettingsRow
          label="Interval (seconds)"
          description="Between 0.2 and 60 seconds."
        >
          <Input
            className="w-28"
            type="number"
            min={0.2}
            max={60}
            step={0.1}
            value={value.interval_sec}
            disabled={disabled}
            onChange={(event) =>
              setValue({ ...value, interval_sec: Number(event.target.value) })
            }
            onBlur={() =>
              void update({
                interval_sec: Math.min(60, Math.max(0.2, value.interval_sec)),
              })
            }
          />
        </SettingsRow>
      ) : null}

      {value.sampling_mode === "fps" ? (
        <SettingsRow
          label="Sampling FPS"
          description="Between 0.1 and 5 frames per second."
        >
          <Input
            className="w-28"
            type="number"
            min={0.1}
            max={5}
            step={0.1}
            value={value.fps}
            disabled={disabled}
            onChange={(event) =>
              setValue({ ...value, fps: Number(event.target.value) })
            }
            onBlur={() =>
              void update({ fps: Math.min(5, Math.max(0.1, value.fps)) })
            }
          />
        </SettingsRow>
      ) : null}

      <SettingsRow
        label="Max frames per automatic pass"
        description="Limits CPU work and request size."
      >
        <Input
          className="w-24"
          type="number"
          min={1}
          max={120}
          value={value.max_frames}
          disabled={disabled}
          onChange={(event) =>
            setValue({ ...value, max_frames: Number(event.target.value) })
          }
          onBlur={() =>
            void update({
              max_frames: Math.min(120, Math.max(1, Math.round(value.max_frames))),
            })
          }
        />
      </SettingsRow>

      <SettingsRow
        label="Max frames per inspect_video call"
        description="Hard safety cap. The agent cannot request more than 16 frames per call."
      >
        <Input
          className="w-24"
          type="number"
          min={1}
          max={16}
          value={value.inspect_max_frames}
          disabled={disabled}
          onChange={(event) =>
            setValue({ ...value, inspect_max_frames: Number(event.target.value) })
          }
          onBlur={() =>
            void update({
              inspect_max_frames: Math.min(
                16,
                Math.max(1, Math.round(value.inspect_max_frames)),
              ),
            })
          }
        />
      </SettingsRow>

      <SettingsRow
        label="Default start offset (seconds)"
        description="Zero starts at the beginning."
      >
        <Input
          className="w-24"
          type="number"
          min={0}
          value={value.start_sec}
          disabled={disabled}
          onChange={(event) =>
            setValue({ ...value, start_sec: Number(event.target.value) })
          }
          onBlur={() =>
            void update({ start_sec: Math.max(0, value.start_sec) })
          }
        />
      </SettingsRow>

      <SettingsRow
        label="Maximum duration (seconds)"
        description="Blank means the full remaining video."
      >
        <Input
          className="w-28"
          type="number"
          min={0.1}
          value={value.max_duration_sec ?? ""}
          disabled={disabled}
          onChange={(event) =>
            setValue({
              ...value,
              max_duration_sec:
                event.target.value === "" ? null : Number(event.target.value),
            })
          }
          onBlur={() =>
            void update({
              max_duration_sec:
                value.max_duration_sec === null
                  ? null
                  : Math.max(0.1, value.max_duration_sec),
            })
          }
        />
      </SettingsRow>

      <SettingsRow
        label="Frame max width"
        description="Maximum output width; Original preserves source dimensions."
      >
        <Select
          value={String(value.width)}
          disabled={disabled}
          onValueChange={(width) =>
            void update({
              width:
                width === "original"
                  ? "original"
                  : (Number(width) as VideoAttachmentSettings["width"]),
            })
          }
        >
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {["384", "512", "768", "1024", "1280"].map((width) => (
              <SelectItem key={width} value={width}>
                {width}px
              </SelectItem>
            ))}
            <SelectItem value="original">Original</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>

      <SettingsRow
        label="Image format"
        description="PNG is useful for crisp subtitle text; JPEG is smaller."
      >
        <Select
          value={value.image_format}
          disabled={disabled}
          onValueChange={(image_format) =>
            void update({
              image_format: image_format as VideoAttachmentSettings["image_format"],
            })
          }
        >
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="jpeg">JPEG</SelectItem>
            <SelectItem value="png">PNG</SelectItem>
            <SelectItem value="webp">WebP</SelectItem>
          </SelectContent>
        </Select>
      </SettingsRow>

      <SettingsRow
        label="Image quality"
        description="Applies to JPEG and WebP (50–100)."
      >
        <div className="flex w-56 items-center gap-3">
          <Slider
            aria-label="Image quality"
            min={50}
            max={100}
            step={1}
            value={[value.quality]}
            disabled={disabled}
            onValueChange={(values) =>
              setValue({ ...value, quality: values[0] ?? 85 })
            }
            onValueCommit={(values) =>
              void update({
                quality: Math.min(100, Math.max(50, Math.round(values[0] ?? value.quality))),
              })
            }
          />
          <span className="w-8 text-right text-xs tabular-nums">{value.quality}</span>
        </div>
      </SettingsRow>

      <SettingsRow
        label="Include frame timestamps"
        description="Adds a timestamp label before every extracted image."
      >
        <Switch
          checked={value.timestamps}
          disabled={disabled}
          onCheckedChange={(timestamps) => void update({ timestamps })}
        />
      </SettingsRow>

      <SettingsRow
        label="Custom ffmpeg / ffprobe path"
        description="Optional ffmpeg executable path or directory. Blank uses PATH."
      >
        <Input
          className="w-64"
          value={value.ffmpeg_path}
          disabled={disabled}
          placeholder="Auto-detect from PATH"
          onChange={(event) =>
            setValue({ ...value, ffmpeg_path: event.target.value })
          }
          onBlur={() => void update({ ffmpeg_path: value.ffmpeg_path })}
        />
      </SettingsRow>

      <SettingsRow
        label="Audio transcription"
        description="Off by default. Uses faster-whisper if installed; otherwise a skip note is returned."
      >
        <Switch
          checked={value.audio_transcription}
          disabled={disabled}
          onCheckedChange={(audio_transcription) =>
            void update({ audio_transcription })
          }
        />
      </SettingsRow>

      <SettingsRow label="Preview" description={summary}>
        <span className="text-sm text-muted-foreground">{summary}</span>
      </SettingsRow>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </SettingsSection>
  );
}
