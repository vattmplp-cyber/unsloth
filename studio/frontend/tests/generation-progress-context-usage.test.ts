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
  carryDraftContextUsageToThread,
  liveContextUsage,
  moveThreadMapEntry,
  monotonicContextUsageUsed,
  selectHeaderContextUsage,
} = await import("../src/features/chat/lib/live-generation-stats.ts");
const {
  resolveHeaderContextWindow,
  shouldRenderContextUsageBar,
} = await import("../src/features/chat/lib/context-window-known.ts");
const { deriveContextUsageBar } = await import(
  "../src/features/chat/lib/context-usage-bar-state.ts"
);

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

test("the unsaved draft key is a first-class header usage source and can be adopted", () => {
  const draft = {
    promptTokens: 4_900,
    completionTokens: 100,
    totalTokens: 5_000,
    contextTokens: 5_000,
    cachedTokens: 0,
    modelId: "external:polystrata/model",
    exact: true,
    compactions: 2,
  };
  const state = {
    activeThreadId: null,
    contextUsage: draft,
    contextUsageByThreadId: { "__default": draft },
  };
  assert.equal(selectHeaderContextUsage(state, "__default")?.totalTokens, 5_000);
  const adopted = carryDraftContextUsageToThread(state.contextUsageByThreadId, "saved-thread", draft);
  assert.equal(adopted["saved-thread"]?.totalTokens, 5_000);
  assert.equal(adopted["__default"]?.totalTokens, 5_000);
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
  assert.equal(selectHeaderContextUsage(state, "thread-b")?.totalTokens, 4_010);
  // A thread without its own saved snapshot must not inherit the previous chat's header base.
  assert.equal(selectHeaderContextUsage(state, "thread-c"), null);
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


test("context usage stays monotonic across provider turns and prefill resets", () => {
  const prefill = (processed: number, total: number | null = null) => ({
    processed,
    total,
    cached: 0,
    tokPerS: null,
    elapsedMs: 0,
    fit: null,
  });
  const turnOneStart = liveContextUsage(
    { prefill: prefill(0), prefillShown: false, decode: null },
    5_000,
  )?.used;
  const turnOneStreamed = liveContextUsage(
    {
      prefill: prefill(395),
      prefillShown: false,
      decode: { tokens: 395, tokPerS: null, draftN: null, draftAccepted: null },
    },
    turnOneStart ?? 5_000,
  )?.used;
  // The provider turn ends; the adapter carries the displayed stream into the durable base
  // before setLivePrefill resets the new provider turn's local counters back to zero.
  const turnTwoStart = liveContextUsage(
    { prefill: prefill(0), prefillShown: false, decode: null },
    turnOneStreamed ?? 5_000,
  )?.used;
  const steps = [
    turnOneStart,
    turnOneStreamed,
    turnTwoStart,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 7_000,
          promptTokens: 6_500,
          completionTokens: 500,
          turnIndex: 2,
          source: "estimated" as const,
        },
      },
      turnTwoStart ?? 5_000,
    )?.used,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 10_000,
          promptTokens: 9_700,
          completionTokens: 300,
          turnIndex: 2,
          source: "provider_usage" as const,
        },
      },
      7_000,
    )?.used,
    liveContextUsage(
      { prefill: prefill(0), prefillShown: false, decode: null },
      10_000,
    )?.used,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 18_000,
          promptTokens: 17_500,
          completionTokens: 500,
          turnIndex: 3,
          source: "provider_usage" as const,
        },
      },
      10_000,
    )?.used,
  ];

  assert.deepEqual(steps, [5_000, 5_395, 5_395, 7_000, 10_000, 10_000, 18_000]);
  assert.ok(steps.every((value, index) =>
    value !== undefined && (index === 0 || value >= steps[index - 1]!),
  ));
  assert.ok(!steps.includes(0));
  assert.ok(!steps.includes(395));
});

test("an exact provider usage snapshot cannot roll the live context display back", () => {
  // A live estimate reaches 4,200 before the provider reports its exact 4,120.
  let displayed = monotonicContextUsageUsed(0, 4_200);
  displayed = monotonicContextUsageUsed(displayed, 4_120);
  assert.equal(displayed, 4_200);

  // Further streamed tokens continue from the high-water mark.
  displayed = monotonicContextUsageUsed(displayed, 4_300);
  assert.equal(displayed, 4_300);

  // A real compacted checkpoint is the sole usage-frame exception.
  assert.equal(monotonicContextUsageUsed(displayed, 3_100, true), 3_100);
});

test("a fitted estimate marked compacted also resets the durable base", () => {
  const compacted = {
    prefill: null,
    prefillShown: false,
    decode: null,
    contextUsage: {
      used: 3_500,
      promptTokens: 3_400,
      completionTokens: 100,
      turnIndex: 4,
      source: "estimated" as const,
      compacted: true,
    },
  };
  assert.deepEqual(liveContextUsage(compacted, 10_000), {
    used: 3_500,
    promptTokens: 3_400,
    completionTokens: 100,
    cached: 0,
    estimated: true,
    turnIndex: 4,
  });
});

test("only an exact provider snapshot marked compacted may lower the durable base", () => {
  const exact = {
    prefill: null,
    prefillShown: false,
    decode: null,
    contextUsage: {
      used: 3_000,
      promptTokens: 2_900,
      completionTokens: 100,
      turnIndex: 4,
      source: "provider_usage" as const,
      compacted: true,
    },
  };
  assert.equal(liveContextUsage(exact, 10_000)?.used, 3_000);

  const unmarked = {
    ...exact,
    contextUsage: { ...exact.contextUsage, compacted: undefined },
  };
  assert.equal(liveContextUsage(unmarked, 10_000)?.used, 10_000);
});

test("provider context_usage parser preserves the compaction authorization bit", () => {
  assert.deepEqual(
    readGenerationProgress({
      type: "generation_progress",
      phase: "context_usage",
      last_prompt_tokens: 2_900,
      last_completion_tokens: 100,
      context_used_tokens: 3_000,
      turn_index: 4,
      source: "provider_usage",
      compacted: true,
    }),
    {
      phase: "context_usage",
      contextUsage: {
        used: 3_000,
        promptTokens: 2_900,
        completionTokens: 100,
        turnIndex: 4,
        source: "provider_usage",
        compacted: true,
      },
    },
  );
});


test("New Chat shows its known 120k window immediately and keeps live usage through two tool turns and save", () => {
  const window = resolveHeaderContextWindow({
    isExternalModel: true,
    cloudContextWindow: 120_000,
    loadedContextLength: null,
    loadedContextKnown: false,
    configuredContextWindow: null,
  });
  assert.equal(window, 120_000);

  // New Chat has no provider snapshot yet, but the selected model's catalog window is enough
  // to mount the header bar and render a real zero, not a missing widget or an em dash.
  assert.equal(
    shouldRenderContextUsageBar({
      enabled: true,
      singleChat: true,
      projectChatHasThread: false,
      hasContextUsage: false,
      contextWindow: window,
    }),
    true,
  );
  const initialFace = deriveContextUsageBar(
    { used: 0, total: window },
    () => "label",
  );
  assert.equal(initialFace?.face, "0 / 120.0k");

  // The first stream belongs to the draft key until assistant-ui creates the remote thread.
  const steps = [
    liveContextUsage(
      { prefill: { processed: 0, total: null, cached: 0, tokPerS: null, elapsedMs: 0, fit: null }, prefillShown: false, decode: null },
      0,
    )?.used ?? 0,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 5_600,
          promptTokens: 5_000,
          completionTokens: 600,
          turnIndex: 1,
          source: "estimated" as const,
        },
      },
      0,
    )?.used,
    liveContextUsage(
      { prefill: { processed: 0, total: null, cached: 0, tokPerS: null, elapsedMs: 0, fit: null }, prefillShown: false, decode: null },
      5_600,
    )?.used,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 8_300,
          promptTokens: 7_600,
          completionTokens: 700,
          turnIndex: 2,
          source: "estimated" as const,
        },
      },
      5_600,
    )?.used,
    liveContextUsage(
      { prefill: { processed: 0, total: null, cached: 0, tokPerS: null, elapsedMs: 0, fit: null }, prefillShown: false, decode: null },
      8_300,
    )?.used,
    liveContextUsage(
      {
        prefill: null,
        prefillShown: false,
        decode: null,
        contextUsage: {
          used: 11_200,
          promptTokens: 10_200,
          completionTokens: 1_000,
          turnIndex: 2,
          source: "provider_usage" as const,
        },
      },
      8_300,
    )?.used,
  ];
  assert.deepEqual(steps, [0, 5_600, 5_600, 8_300, 8_300, 11_200]);
  assert.ok(steps.every((value, index) =>
    value !== undefined && (index === 0 || value >= steps[index - 1]!),
  ));

  const draftUsage = {
    promptTokens: 10_200,
    completionTokens: 1_000,
    totalTokens: 11_200,
    contextTokens: 11_200,
    cachedTokens: 0,
    modelId: "external:provider/model",
  };
  const draftByThreadId = { "other-thread": {
    promptTokens: 900,
    completionTokens: 100,
    totalTokens: 1_000,
    cachedTokens: 0,
    modelId: "other-model",
  } };
  const savedByThreadId = carryDraftContextUsageToThread(
    draftByThreadId,
    "saved-thread",
    draftUsage,
  );
  assert.equal(savedByThreadId["saved-thread"]?.totalTokens, 11_200);
  assert.equal(savedByThreadId["other-thread"]?.totalTokens, 1_000);

  const draftLive = {
    prefill: { processed: 10_200, total: 10_200, cached: 0, tokPerS: null, elapsedMs: 0, fit: null },
    prefillShown: true,
    decode: { tokens: 1_000, tokPerS: 20, draftN: null, draftAccepted: null },
    contextUsage: {
      used: 11_200,
      promptTokens: 10_200,
      completionTokens: 1_000,
      turnIndex: 2,
      source: "provider_usage" as const,
    },
  };
  const liveByThreadId = moveThreadMapEntry(
    { "__default": draftLive },
    "__default",
    "saved-thread",
  );
  assert.equal(liveByThreadId["__default"], undefined);
  assert.equal(liveContextUsage(liveByThreadId["saved-thread"], 8_300)?.used, 11_200);

  const savedState = {
    activeThreadId: "saved-thread",
    contextUsage: draftUsage,
    contextUsageByThreadId: savedByThreadId,
  };
  assert.equal(
    selectHeaderContextUsage(savedState, "saved-thread")?.totalTokens,
    11_200,
  );
});

test("known local draft context uses its selected pin, not the outgoing resident model", () => {
  assert.equal(
    resolveHeaderContextWindow({
      isExternalModel: false,
      cloudContextWindow: null,
      loadedContextLength: 32_768,
      loadedContextKnown: false,
      configuredContextWindow: 120_000,
    }),
    120_000,
  );
  assert.equal(
    resolveHeaderContextWindow({
      isExternalModel: false,
      cloudContextWindow: null,
      loadedContextLength: 120_000,
      loadedContextKnown: true,
      configuredContextWindow: 32_768,
    }),
    120_000,
  );
});
