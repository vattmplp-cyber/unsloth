// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import type { LiveGenerationProgress } from "../stores/chat-runtime-store";

export type GenerationStatsUpdates = "settled" | "realtime";

export type HeaderContextUsageSnapshot = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  recountedTokens?: number;
  contextTokens?: number;
  cachedTokens: number;
  cacheWriteTokens?: number;
  modelId?: string;
  reasoningKey?: string;
  estimated?: boolean;
  exact?: boolean;
  compactions?: number;
  contextWindow?: number;
  contextWindowDisplayOnly?: boolean;
};

/** Carries the visible draft's last snapshot into the remote thread created for its first turn. */
export function carryDraftContextUsageToThread(
  byThreadId: Record<string, HeaderContextUsageSnapshot>,
  threadId: string,
  draftUsage: HeaderContextUsageSnapshot | null | undefined,
): Record<string, HeaderContextUsageSnapshot> {
  if (!draftUsage) return byThreadId;
  const existing = byThreadId[threadId];
  const draftIsExact = draftUsage.exact === true || draftUsage.estimated !== true;
  const existingIsExact = existing?.exact === true || existing?.estimated !== true;
  if (existing && existingIsExact && !draftIsExact) return byThreadId;
  return { ...byThreadId, [threadId]: draftUsage };
}

/** Re-keys live generation data when assistant-ui replaces its draft key with a remote thread id. */
export function moveThreadMapEntry<T>(
  byThreadId: Record<string, T>,
  fromThreadId: string,
  toThreadId: string,
): Record<string, T> {
  const entry = byThreadId[fromThreadId];
  if (
    fromThreadId === toThreadId ||
    entry === undefined ||
    byThreadId[toThreadId] !== undefined
  ) {
    return byThreadId;
  }
  const next = { ...byThreadId };
  delete next[fromThreadId];
  next[toThreadId] = entry;
  return next;
}

type HeaderContextUsageState = {
  activeThreadId: string | null;
  contextUsage: HeaderContextUsageSnapshot | null;
  contextUsageByThreadId: Record<string, HeaderContextUsageSnapshot>;
};

/** The thread's keyed snapshot is the durable source shared by live runs and history hydration. */
export function selectHeaderContextUsage(
  state: HeaderContextUsageState,
  threadKey: string,
): HeaderContextUsageSnapshot | null {
  return (
    state.contextUsageByThreadId[threadKey] ??
    (threadKey === "__default" || state.activeThreadId === threadKey
      ? state.contextUsage
      : null)
  );
}

export const GENERATION_STATS_UPDATES: readonly GenerationStatsUpdates[] = [
  "settled",
  "realtime",
];

export const DEFAULT_GENERATION_STATS_UPDATES: GenerationStatsUpdates =
  "settled";

// Under the server's 250 ms decode cadence, so throttling never drops a frame it sends, only bursts.
export const LIVE_STATS_INTERVAL_MS = 200;

export function normaliseGenerationStatsUpdates(
  value: unknown,
): GenerationStatsUpdates {
  return value === "realtime" ? "realtime" : DEFAULT_GENERATION_STATS_UPDATES;
}

export type ThrottleClock = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const defaultClock: ThrottleClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) =>
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Leading and trailing: the last change always lands. */
export function createTrailingThrottle(
  intervalMs: number,
  run: () => void,
  clock: ThrottleClock = defaultClock,
): { schedule: () => void; cancel: () => void } {
  let lastRunAt = Number.NEGATIVE_INFINITY;
  let pending: unknown = null;
  const fire = () => {
    pending = null;
    lastRunAt = clock.now();
    run();
  };
  return {
    schedule: () => {
      if (pending !== null) return;
      const wait = lastRunAt + intervalMs - clock.now();
      if (wait <= 0) fire();
      else pending = clock.setTimeout(fire, wait);
    },
    cancel: () => {
      if (pending !== null) clock.clearTimeout(pending);
      pending = null;
    },
  };
}

/** Keep the displayed context count monotonic until a real compaction is reported. */
export function monotonicContextUsageUsed(
  previousDisplayUsed: number,
  incomingUsed: number,
  compacted = false,
): number {
  const incoming = Math.max(0, Number.isFinite(incomingUsed) ? incomingUsed : 0);
  if (compacted) return incoming;
  const previous = Math.max(
    0,
    Number.isFinite(previousDisplayUsed) ? previousDisplayUsed : 0,
  );
  return Math.max(previous, incoming);
}

export type LiveContextUsage = {
  used: number;
  promptTokens: number;
  completionTokens: number;
  cached: number;
  estimated?: boolean;
  turnIndex?: number;
};

/** Null when there is no live sample; smaller turn-local counts never erase the durable base. */
export function liveContextUsage(
  live: LiveGenerationProgress | undefined,
  baseUsed = 0,
): LiveContextUsage | null {
  const base = Math.max(0, Number.isFinite(baseUsed) ? baseUsed : 0);
  const reported = live?.contextUsage;
  if (reported && !live?.compacting && !live?.settled) {
    const compactedCheckpoint = reported.compacted === true;
    const used = compactedCheckpoint ? reported.used : Math.max(base, reported.used);
    const promptTokens = compactedCheckpoint
      ? reported.promptTokens
      : Math.max(base, reported.promptTokens);
    return {
      used,
      promptTokens,
      completionTokens: Math.max(0, used - promptTokens),
      cached: 0,
      estimated:
        reported.source === "estimated" ||
        (!compactedCheckpoint && used !== reported.used),
      turnIndex: reported.turnIndex,
    };
  }

  const prefill = live?.prefill;
  if (!prefill || live?.compacting || live?.settled) return null;
  const cached = prefill.cached ?? 0;
  const decode = live.decode;
  // processed is turn-local. A new provider turn can restart at zero while
  // the conversation is still present, so it can only raise the durable base.
  const knownPromptTokens = decode
    ? (prefill.total ?? prefill.processed)
    : prefill.processed;
  const promptTokens = Math.max(base, knownPromptTokens);
  const completionTokens = decode?.tokens ?? 0;
  return {
    used: promptTokens + completionTokens,
    promptTokens,
    completionTokens,
    cached,
  };
}
