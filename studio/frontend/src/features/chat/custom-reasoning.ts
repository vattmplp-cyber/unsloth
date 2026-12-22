// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

/** Explicit connection contract, never inferred from a URL or a model name. */
export const CUSTOM_REASONING_STYLES = [
  "reasoning_effort",
  "reasoning",
  "thinking",
  "chat_template_kwargs.enable_thinking",
] as const;

export type CustomReasoningStyle = (typeof CUSTOM_REASONING_STYLES)[number];

export const DEFAULT_CUSTOM_REASONING_EFFORT_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
] as const;

export const STANDARD_CUSTOM_REASONING_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const MAX_CUSTOM_REASONING_EFFORT_LEVELS = 32;
const MAX_CUSTOM_REASONING_EFFORT_LENGTH = 64;

export type CustomReasoningConfig = {
  enabled: boolean;
  style: CustomReasoningStyle;
  reasoning_effort_levels?: string[];
};

/** Preserve provider order while rejecting malformed entries and falling back on an empty list. */
export function normalizeCustomReasoningEffortLevels(
  value: unknown,
): string[] | undefined {
  if (value == null) return [...DEFAULT_CUSTOM_REASONING_EFFORT_LEVELS];
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_REASONING_EFFORT_LEVELS * 4) {
    return undefined;
  }
  const levels: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") return undefined;
    const level = entry.trim();
    if (!level) continue;
    if (level.length > MAX_CUSTOM_REASONING_EFFORT_LENGTH) return undefined;
    if (!seen.has(level)) {
      seen.add(level);
      levels.push(level);
    }
  }
  if (levels.length > MAX_CUSTOM_REASONING_EFFORT_LEVELS) return undefined;
  return levels.length > 0 ? levels : [...DEFAULT_CUSTOM_REASONING_EFFORT_LEVELS];
}

/** Cached or legacy malformed contracts fail closed. */
export function normalizeCustomReasoningConfig(
  value: unknown,
): CustomReasoningConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const config = value as Record<string, unknown>;
  if (
    Object.keys(config).some(
      (key) =>
        key !== "enabled" &&
        key !== "style" &&
        key !== "reasoning_effort_levels",
    ) ||
    typeof config.enabled !== "boolean" ||
    !CUSTOM_REASONING_STYLES.includes(config.style as CustomReasoningStyle)
  ) {
    return undefined;
  }
  const levels = normalizeCustomReasoningEffortLevels(
    config.reasoning_effort_levels,
  );
  if (!levels) return undefined;
  return {
    enabled: config.enabled,
    style: config.style as CustomReasoningStyle,
    ...(config.style === "reasoning_effort"
      ? { reasoning_effort_levels: levels }
      : {}),
  };
}

/** Build an explicit, normalized config for a Custom connection save. */
export function buildCustomReasoningConfigForSave(
  enabled: boolean,
  value: unknown,
): CustomReasoningConfig {
  const current = normalizeCustomReasoningConfig(value);
  const style = current?.style ?? "reasoning_effort";
  return {
    enabled,
    style,
    ...(style === "reasoning_effort"
      ? {
          reasoning_effort_levels:
            current?.reasoning_effort_levels ??
            [...DEFAULT_CUSTOM_REASONING_EFFORT_LEVELS],
        }
      : {}),
  };
}

/** Studio's generic controls; the backend alone translates them to the selected wire style. */
export function customReasoningRequestFields(
  value: unknown,
  enabled: boolean,
  effort: string,
): {
  reasoning_effort?: string;
  thinking?: { type: "enabled" | "disabled" };
} {
  const config = normalizeCustomReasoningConfig(value);
  if (!config?.enabled) return {};
  if (config.style === "reasoning_effort") {
    const levels =
      config.reasoning_effort_levels ?? [...DEFAULT_CUSTOM_REASONING_EFFORT_LEVELS];
    // Never send an old value after its connection removed it from the allowed ladder.
    if (!enabled || effort === "none") {
      return levels.includes("none") ? { reasoning_effort: "none" } : {};
    }
    if (levels.includes(effort)) return { reasoning_effort: effort };
    const fallback = levels.includes("medium")
      ? "medium"
      : levels.find((level) => level !== "none");
    return fallback ? { reasoning_effort: fallback } : {};
  }
  if (config.style === "reasoning") {
    const level = effort === "low" || effort === "high" ? effort : "medium";
    return { reasoning_effort: !enabled || effort === "none" ? "none" : level };
  }
  return { thinking: { type: enabled ? "enabled" : "disabled" } };
}
