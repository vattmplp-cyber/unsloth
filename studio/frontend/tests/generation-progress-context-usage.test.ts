// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";

import { registerBundlerResolver } from "./helpers/kit.ts";

registerBundlerResolver();

const { readGenerationProgress } = await import(
  "../src/features/chat/lib/generation-progress.ts"
);
const {
  liveContextUsage,
  selectHeaderContextUsage,
} = await import("../src/features/chat/lib/live-generation-stats.ts");

test("provider context_usage frames keep only the latest turn snapshot", () => {
  assert.deepEqual(
    readGenerationProgress({
      type: "generation_progress",
      phase: "context_usage",
      last_prompt_tokens: 21_600,
      last_completion_tokens: 32,
      context_used_tokens: 21_632,
      turn_index: 3,
      source: "provider_usage",
    }),
    {
      phase: "context_usage",
      contextUsage: {
        used: 21_632,
        promptTokens: 21_600,
        completionTokens: 32,
        turnIndex: 3,
        source: "provider_usage",
      },
    },
  );
});

test("malformed or cumulative-only context usage is rejected", () => {
  assert.equal(
    readGenerationProgress({
      phase: "context_usage",
      last_prompt_tokens: 21_600,
      last_completion_tokens: 32,
      context_used_tokens: 43_632,
      turn_index: 3,
      source: "provider_usage",
    }),
    null,
  );
  assert.equal(
    readGenerationProgress({
      phase: "context_usage",
      last_prompt_tokens: -1,
      last_completion_tokens: 32,
      context_used_tokens: 31,
      turn_index: 3,
      source: "estimated",
    }),
    null,
  );
});

test("the last-turn snapshot is preferred while running but yields to settled stats", () => {
  const snapshot = {
    prefill: null,
    prefillShown: false,
    decode: null,
    contextUsage: {
      used: 21_632,
      promptTokens: 21_600,
      completionTokens: 32,
      turnIndex: 3,
      source: "provider_usage" as const,
    },
  };
  const live: NonNullable<Parameters<typeof liveContextUsage>[0]> = snapshot;

  assert.deepEqual(liveContextUsage(live), {
    used: 21_632,
    promptTokens: 21_600,
    completionTokens: 32,
    cached: 0,
    estimated: false,
    turnIndex: 3,
  });
  assert.equal(liveContextUsage({ ...snapshot, settled: true }), null);
});

test("header selector observes per-thread context updates without a reload", () => {
  const oldUsage = {
    promptTokens: 18_000,
    completionTokens: 200,
    totalTokens: 18_200,
    cachedTokens: 0,
  };
  const newUsage = {
    promptTokens: 21_600,
    completionTokens: 32,
    totalTokens: 21_632,
    contextTokens: 21_632,
    cachedTokens: 0,
  };
  const state = {
    activeThreadId: "thread-a",
    contextUsage: oldUsage,
    contextUsageByThreadId: { "thread-a": oldUsage },
  };

  assert.equal(selectHeaderContextUsage(state, "thread-a")?.totalTokens, 18_200);

  // This is the Zustand update path used by setThreadContextUsage/setContextUsage.
  state.contextUsageByThreadId["thread-a"] = newUsage;
  state.contextUsage = newUsage;
  assert.equal(selectHeaderContextUsage(state, "thread-a")?.contextTokens, 21_632);

  // A different active chat must not replace the header's selected thread snapshot.
  state.activeThreadId = "thread-b";
  state.contextUsage = {
    promptTokens: 4_000,
    completionTokens: 10,
    totalTokens: 4_010,
    cachedTokens: 0,
  };
  assert.equal(selectHeaderContextUsage(state, "thread-a")?.totalTokens, 21_632);
});

test("estimated streamed text updates the live meter independently of the settled preference", () => {
  const live = {
    prefill: null,
    prefillShown: false,
    decode: null,
    contextUsage: {
      used: 22_100,
      promptTokens: 21_600,
      completionTokens: 500,
      turnIndex: 0,
      source: "estimated" as const,
    },
  };
  assert.deepEqual(liveContextUsage(live), {
    used: 22_100,
    promptTokens: 21_600,
    completionTokens: 500,
    cached: 0,
    estimated: true,
    turnIndex: 0,
  });
});
