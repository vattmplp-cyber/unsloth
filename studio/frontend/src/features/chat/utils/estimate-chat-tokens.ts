// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import type { MessageRecord } from "../types";
import { orderBySelectedBranch } from "./message-order.ts";

const NON_TEXT_TAILS = ["\n__RAG_SOURCES__:", "\n__MCP_IMAGES__:"] as const;
// Inline media is transported as a data URL, not ordinary prompt text. Its token cost is model- and
// resolution-dependent; this estimator is explicitly "without attachments", so exclude the payload.
const INLINE_MEDIA_DATA_URL =
  /data:(?:image|audio|video)\/[a-z0-9.+-]+(?:;[a-z0-9!#const RAG_SOURCES_TAIL = "\n__RAG_SOURCES__:";

function modelVisibleLength(resultText: string): number {
  const tail = resultText.lastIndexOf(RAG_SOURCES_TAIL);
  return tail < 0 ? resultText.length : tail;
}

function partChars(part: unknown): number {
  const value = part as {
    type?: unknown;
    text?: unknown;
    argsText?: unknown;
    result?: unknown;
    provenance?: { source?: unknown };
  } | null;
  if (typeof value?.text === "string") return value.text.length;
  if (value?.type !== "tool-call" || value.provenance?.source !== "local") return 0;
  const result = value.result as { text?: unknown } | string | null | undefined;
  const resultText =
    typeof result === "string" ? result : typeof result?.text === "string" ? result.text : "";
  return (
    (typeof value.argsText === "string" ? value.argsText.length : 0) +
    modelVisibleLength(resultText)
  );
}^_.+-]+=[a-z0-9!#const RAG_SOURCES_TAIL = "\n__RAG_SOURCES__:";

function modelVisibleLength(resultText: string): number {
  const tail = resultText.lastIndexOf(RAG_SOURCES_TAIL);
  return tail < 0 ? resultText.length : tail;
}

function partChars(part: unknown): number {
  const value = part as {
    type?: unknown;
    text?: unknown;
    argsText?: unknown;
    result?: unknown;
    provenance?: { source?: unknown };
  } | null;
  if (typeof value?.text === "string") return value.text.length;
  if (value?.type !== "tool-call" || value.provenance?.source !== "local") return 0;
  const result = value.result as { text?: unknown } | string | null | undefined;
  const resultText =
    typeof result === "string" ? result : typeof result?.text === "string" ? result.text : "";
  return (
    (typeof value.argsText === "string" ? value.argsText.length : 0) +
    modelVisibleLength(resultText)
  );
}^_.+-]+)*;base64,[a-z0-9+/=_-]+/gi;

function modelVisibleLength(resultText: string): number {
  // These envelopes are consumed into non-text image/source parts before the provider sees the
  // prompt. Counting their JSON/base64 serialization as chars/4 can add hundreds of thousands of
  // fictitious tokens. Match the backend text_before_envelope() handling without parsing images.
  let visibleEnd = resultText.length;
  for (const marker of NON_TEXT_TAILS) {
    const tail = resultText.lastIndexOf(marker);
    if (tail >= 0) visibleEnd = Math.min(visibleEnd, tail);
  }
  return resultText.slice(0, visibleEnd).replace(INLINE_MEDIA_DATA_URL, "").length;
}

function partChars(part: unknown): number {
  const value = part as {
    type?: unknown;
    text?: unknown;
    argsText?: unknown;
    result?: unknown;
    provenance?: { source?: unknown };
  } | null;
  if (!value || typeof value !== "object") return 0;

  // A tool call text/binary property is not a text part. Price only its arguments and the
  // plain-text result that is replayed to the model.
  if (value.type === "tool-call") {
    if (value.provenance?.source !== "local") return 0;
    const result = value.result as { text?: unknown } | string | null | undefined;
    const resultText =
      typeof result === "string" ? result : typeof result?.text === "string" ? result.text : "";
    return (
      (typeof value.argsText === "string" ? modelVisibleLength(value.argsText) : 0) +
      modelVisibleLength(resultText)
    );
  }

  // File/image/audio/video parts carry bytes or handles, never text for this attachment-free estimate.
  if (value.type === "image" || value.type === "file" || value.type === "audio" || value.type === "video" || value.type === "binary") {
    return 0;
  }
  if (typeof value.text === "string") return modelVisibleLength(value.text);
  return 0;
}

type ContextTruncationMarker = {
  dropped_messages?: unknown;
  boundary_messages?: unknown;
  prompt_tokens_after?: unknown;
  fits?: unknown;
  checkpoint_started?: unknown;
  summarized?: unknown;
  summary_covered?: unknown;
};

type SavedCompactionMarker = {
  afterToolCallId?: unknown;
  truncation?: ContextTruncationMarker;
};

type CompactionCheckpoint = {
  index: number;
  marker: ContextTruncationMarker;
  afterToolCallId: string | null;
  providerToolCallsBefore?: number;
};

function positiveTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

function messageChars(record: MessageRecord, partStart = 0): number {
  const content = record.content as unknown;
  if (typeof content === "string") return partStart === 0 ? content.length : 0;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (let index = partStart; index < content.length; index += 1) {
    chars += partChars(content[index]);
  }
  return chars;
}

function estimateOrderedMessagesTokenCount(
  records: readonly MessageRecord[],
  firstPartStart = 0,
): number | null {
  let chars = 0;
  for (let index = 0; index < records.length; index += 1) {
    chars += messageChars(records[index], index === 0 ? firstPartStart : 0);
  }
  return chars > 0 ? Math.max(1, Math.round(chars / 4)) : null;
}

function isCompactionCheckpoint(
  marker: ContextTruncationMarker | undefined,
): marker is ContextTruncationMarker {
  if (!marker) return false;
  return (
    (positiveTokenCount(marker.dropped_messages) ?? 0) > 0 ||
    (positiveTokenCount(marker.summary_covered) ?? 0) > 0 ||
    marker.checkpoint_started === true ||
    marker.summarized === true
  );
}

function latestCompactionCheckpoint(
  records: readonly MessageRecord[],
): CompactionCheckpoint | null {
  let latest: CompactionCheckpoint | null = null;
  for (let index = 0; index < records.length; index += 1) {
    const metadata = records[index]?.metadata;
    const custom =
      metadata?.custom && typeof metadata.custom === "object"
        ? (metadata.custom as Record<string, unknown>)
        : metadata;
    const persisted = Array.isArray(custom?.compactionMarkers)
      ? (custom.compactionMarkers as SavedCompactionMarker[])
      : [];
    const markers = persisted.length > 0
      ? persisted
      : [{
          afterToolCallId: null,
          truncation: custom?.contextTruncation as ContextTruncationMarker | undefined,
        }];
    for (const saved of markers) {
      const marker = saved?.truncation;
      if (!isCompactionCheckpoint(marker)) continue;
      latest = {
        index,
        marker,
        afterToolCallId:
          typeof saved.afterToolCallId === "string" ? saved.afterToolCallId : null,
      };
    }
    const providerCompaction = custom?.providerCompaction;
    if (providerCompaction && typeof providerCompaction === "object") {
      latest = {
        index,
        marker: {},
        afterToolCallId: null,
        providerToolCallsBefore: positiveTokenCount(custom?.providerCompactionAfterToolCalls) ?? 0,
      };
    }
  }
  return latest;
}

function partStartAfterToolCall(
  record: MessageRecord,
  toolCallId: string | null,
): number {
  if (toolCallId === null) return 0;
  const content = record.content as unknown;
  if (!Array.isArray(content)) return 0;
  const anchor = content.findIndex((part) => {
    const value = part as { type?: unknown; toolCallId?: unknown } | null;
    return value?.type === "tool-call" && value.toolCallId === toolCallId;
  });
  return anchor < 0 ? 0 : anchor + 1;
}

function partStartAfterToolCallCount(record: MessageRecord, count: number): number {
  if (count <= 0) return 0;
  const content = record.content as unknown;
  if (!Array.isArray(content)) return 0;
  let seen = 0;
  for (let index = 0; index < content.length; index += 1) {
    const value = content[index] as { type?: unknown } | null;
    if (value?.type !== "tool-call") continue;
    seen += 1;
    if (seen === count) return index + 1;
  }
  return 0;
}

export function estimateMessagesTokenCount(
  records: readonly MessageRecord[] | null | undefined,
): number | null {
  if (!records || records.length === 0) return null;
  const branch = orderBySelectedBranch(records.slice());
  const checkpoint = latestCompactionCheckpoint(branch);
  if (checkpoint) {
    // prompt_tokens_after is the provider-counted summary + retained prompt at the checkpoint.
    // Add only the reply and later turns; the old transcript is no longer in the active context.
    const promptBase = positiveTokenCount(checkpoint.marker.prompt_tokens_after);
    if (promptBase !== null) {
      const tail = branch.slice(checkpoint.index);
      const firstPart = partStartAfterToolCall(tail[0], checkpoint.afterToolCallId);
      return promptBase + (estimateOrderedMessagesTokenCount(tail, firstPart) ?? 0);
    }
    if (checkpoint.providerToolCallsBefore !== undefined) {
      const tail = branch.slice(checkpoint.index);
      const firstPart = partStartAfterToolCallCount(tail[0], checkpoint.providerToolCallsBefore);
      return estimateOrderedMessagesTokenCount(tail, firstPart);
    }

    const boundary = positiveTokenCount(checkpoint.marker.boundary_messages) ??
      (checkpoint.marker.fits === true
        ? positiveTokenCount(checkpoint.marker.dropped_messages)
        : null);
    if (boundary !== null) {
      const start = Math.min(boundary, branch.length);
      return estimateOrderedMessagesTokenCount(branch.slice(start));
    }
  }
  return estimateOrderedMessagesTokenCount(branch);
}

// Text and Studio-run tool payloads, about 4 characters a token: shown until a loaded model counts the chat exactly.
export function estimateContextUsage(
  records: readonly MessageRecord[] | null | undefined,
) {
  const tokens = estimateMessagesTokenCount(records);
  if (tokens === null) return null;
  return {
    promptTokens: tokens,
    completionTokens: 0,
    totalTokens: tokens,
    cachedTokens: 0,
    estimated: true,
  };
}
