// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";
import { enText } from "./helpers/en-text.ts";

import { deriveContextUsageBar } from "../src/features/chat/lib/context-usage-bar-state.ts";
import type { MessageRecord } from "../src/features/chat/types.ts";
import { branchContextUsage } from "../src/features/chat/utils/saved-context-usage.ts";
import {
  estimateContextUsage,
  estimateMessagesTokenCount,
} from "../src/features/chat/utils/estimate-chat-tokens.ts";

function record(
  id: string,
  role: MessageRecord["role"],
  text: string,
  createdAt: number,
  parentId?: string,
  metadata?: Record<string, unknown>,
): MessageRecord {
  return {
    id,
    threadId: "t",
    role,
    content: [{ type: "text", text }] as MessageRecord["content"],
    createdAt,
    ...(parentId ? { parentId } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

test("text length over four, at least one token", () => {
  assert.equal(estimateMessagesTokenCount([record("1", "user", "a".repeat(3600), 1)]), 900);
  assert.equal(estimateMessagesTokenCount([record("1", "user", "hi", 1)]), 1);
});

test("an empty or textless chat has no estimate", () => {
  assert.equal(estimateMessagesTokenCount([]), null);
  assert.equal(estimateMessagesTokenCount(null), null);
  assert.equal(estimateContextUsage([record("1", "user", "", 1)]), null);
});

test("only the selected branch is counted", () => {
  const messages = [
    record("1", "user", "a".repeat(40), 100),
    record("2", "assistant", "b".repeat(400), 200, "1"),
    record("3", "assistant", "c".repeat(80), 300, "1"),
    record("4", "user", "d".repeat(40), 400, "3"),
  ];
  assert.equal(estimateMessagesTokenCount(messages), 40);
});


test("a compacted branch is estimated from the summary baseline and only post-checkpoint messages", () => {
  const reply = "post-checkpoint reply ".repeat(100);
  const question = "new question ".repeat(100);
  const records = [
    record("1", "user", "old ".repeat(20_000), 1),
    record("2", "assistant", "old reply ".repeat(20_000), 2),
    record("3", "user", "old follow-up ".repeat(20_000), 3),
    record("4", "assistant", "old answer ".repeat(20_000), 4),
    record("5", "assistant", reply, 5, undefined, {
      contextTruncation: {
        dropped_messages: 4,
        boundary_messages: 4,
        summary_covered: 4,
        summarized: true,
        fits: true,
        prompt_tokens_after: 58_000,
      },
    }),
    record("6", "user", question, 6),
  ];

  assert.equal(
    estimateMessagesTokenCount(records),
    58_000 + Math.round((reply.length + question.length) / 4),
  );
});


test("a tool-loop compaction baseline does not count assistant parts already in that prompt", () => {
  const beforeCheckpoint = {
    type: "tool-call",
    toolCallId: "call-before-checkpoint",
    toolName: "python",
    argsText: "a".repeat(4_000),
    result: { text: "b".repeat(4_000) },
    provenance: { source: "local", round_id: 1 },
  };
  const afterCheckpoint = {
    type: "tool-call",
    toolCallId: "call-after-checkpoint",
    toolName: "browser",
    argsText: "c".repeat(2_000),
    result: { text: "d".repeat(2_000) },
    provenance: { source: "local", round_id: 2 },
  };
  const reply = "final answer ".repeat(100);
  const question = "new question ".repeat(100);
  const assistant = record("5", "assistant", "", 5, undefined, {
    compactionMarkers: [
      {
        afterToolCallId: "call-before-checkpoint",
        truncation: {
          dropped_messages: 4,
          boundary_messages: 4,
          summarized: true,
          summary_covered: 4,
          fits: true,
          prompt_tokens_after: 58_000,
        },
      },
    ],
    // The aggregate fit can be refreshed by later tool passes. The marker's own count and
    // afterToolCallId stay paired so already-priced tool history isn't added twice.
    contextTruncation: {
      dropped_messages: 4,
      boundary_messages: 4,
      summarized: true,
      summary_covered: 4,
      fits: true,
      prompt_tokens_after: 66_000,
    },
  });
  const records = [
    record("1", "user", "old ".repeat(20_000), 1),
    record("2", "assistant", "old answer ".repeat(20_000), 2),
    record("3", "user", "old follow-up ".repeat(20_000), 3),
    record("4", "assistant", "old final ".repeat(20_000), 4),
    {
      ...assistant,
      content: [
        beforeCheckpoint,
        afterCheckpoint,
        { type: "text", text: reply },
      ] as MessageRecord["content"],
    },
    record("6", "user", question, 6),
  ];

  assert.equal(
    estimateMessagesTokenCount(records),
    58_000 +
      Math.round(
        (2_000 + 2_000 + reply.length + question.length) / 4,
      ),
  );
});

test("a compaction before the first assistant tool call still counts the full reply", () => {
  const reply = "answer after initial compaction ".repeat(100);
  const records = [
    record("1", "user", "old ".repeat(20_000), 1),
    record("2", "assistant", "old reply ".repeat(20_000), 2),
    record("3", "assistant", reply, 3, undefined, {
      compactionMarkers: [
        {
          afterToolCallId: null,
          truncation: {
            dropped_messages: 2,
            boundary_messages: 2,
            summarized: true,
            summary_covered: 2,
            fits: true,
            prompt_tokens_after: 58_000,
          },
        },
      ],
    }),
  ];

  assert.equal(
    estimateMessagesTokenCount(records),
    58_000 + Math.round(reply.length / 4),
  );
});

test("six native provider compactions never reintroduce the archived transcript into the estimate", () => {
  const records: MessageRecord[] = [];
  for (let index = 0; index < 6; index += 1) {
    records.push(
      record(`old-user-${index}`, "user", "archived history ".repeat(20_000), index * 2 + 1),
      record(
        `old-assistant-${index}`,
        "assistant",
        index === 5 ? "active summary ".repeat(200) : "archived response ".repeat(20_000),
        index * 2 + 2,
        undefined,
        {
          providerCompaction: { type: "compaction", encrypted_content: `opaque-${index}` },
          providerCompactionAfterToolCalls: 0,
        },
      ),
    );
  }
  records.push(record("active-user", "user", "new question ".repeat(200), 13));

  const estimated = estimateMessagesTokenCount(records);
  assert.ok(estimated !== null);
  assert.ok(estimated < 120_000, `active window estimate unexpectedly large: ${estimated}`);
  assert.equal(
    estimated,
    Math.round(("active summary ".repeat(200).length + "new question ".repeat(200).length) / 4),
  );
});

test("a legacy compaction checkpoint without prompt token metadata still skips the evicted prefix", () => {
  const kept = "kept ".repeat(100);
  const recent = "recent ".repeat(100);
  const records = [
    record("1", "user", "old ".repeat(10_000), 1),
    record("2", "assistant", "old ".repeat(10_000), 2),
    record("3", "user", "old ".repeat(10_000), 3),
    record("4", "assistant", "old ".repeat(10_000), 4),
    record("5", "assistant", kept, 5, undefined, {
      contextTruncation: {
        dropped_messages: 4,
        boundary_messages: 4,
        fits: true,
      },
    }),
    record("6", "user", recent, 6),
  ];

  assert.equal(
    estimateMessagesTokenCount(records),
    Math.round((kept.length + recent.length) / 4),
  );
});

test("the estimate is flagged so a count replaces it", () => {
  assert.deepEqual(estimateContextUsage([record("1", "user", "a".repeat(400), 1)]), {
    promptTokens: 100,
    completionTokens: 0,
    totalTokens: 100,
    cachedTokens: 0,
    estimated: true,
  });
});

test("an estimate without a window reads as approximate tokens", () => {
  const state = deriveContextUsageBar({
    used: 4100,
    total: null,
    promptTokens: 4100,
    completionTokens: 0,
    estimated: true,
  }, enText);
  assert.ok(state);
  assert.equal(state.face, "~4.1k tokens");
  assert.equal(state.compactFace, "~4.1k");
  assert.equal(state.totalRowValue, "~4,100");
  assert.equal(state.percent, null);
  assert.equal(state.hasUsageDetails, false);
});

test("an estimate against a window gives a ratio but no limit advice", () => {
  const state = deriveContextUsageBar({ used: 30000, total: 32768, estimated: true }, enText);
  assert.ok(state);
  assert.equal(state.face, "~30.0k / 32.8k");
  assert.equal(state.percent, (30000 / 32768) * 100);
  assert.equal(state.advice, "none");
  const exact = deriveContextUsageBar({ used: 30000, total: 32768 }, enText);
  assert.equal(exact?.advice, "stops-at-limit");
});

test("a tool call Studio ran counts its arguments and the result the model read", () => {
  const reply = (part: Record<string, unknown>): MessageRecord => ({
    id: "2",
    threadId: "t",
    role: "assistant",
    content: [part, { type: "text", text: "a".repeat(40) }] as unknown as MessageRecord["content"],
    createdAt: 2,
  });
  const call = { type: "tool-call", toolCallId: "c1", toolName: "python", argsText: "b".repeat(40) };
  const local = { source: "local", round_id: 1 };
  assert.equal(estimateMessagesTokenCount([reply({ ...call, provenance: local, result: "c".repeat(320) })]), 100);
  assert.equal(
    estimateMessagesTokenCount([reply({ ...call, provenance: local, result: { text: "c".repeat(320), images: [{ data: "d".repeat(4000) }] } })]),
    100,
  );
  assert.equal(estimateMessagesTokenCount([reply({ ...call, provenance: local, result: { rows: ["d".repeat(4000)] } })]), 20);
  assert.equal(estimateMessagesTokenCount([reply({ ...call, result: "c".repeat(320) })]), 10);
});

test("a retrieval result's source map feeds the citation card, not the model, so it is not counted", () => {
  const map = JSON.stringify([{ chunkId: "c1", filename: "a.pdf", text: "c".repeat(400) }]);
  const reply = (result: string): MessageRecord => ({
    id: "2",
    threadId: "t",
    role: "assistant",
    content: [
      { type: "tool-call", toolCallId: "c1", toolName: "search_knowledge_base", args: {}, argsText: "", result, provenance: { source: "local", round_id: 1 } },
    ] as unknown as MessageRecord["content"],
    createdAt: 2,
  });
  assert.equal(estimateMessagesTokenCount([reply(`${"c".repeat(400)}\n__RAG_SOURCES__:${map}`)]), 100);
  assert.equal(estimateMessagesTokenCount([reply("c".repeat(400))]), 100);
});


test("view_image MCP base64 envelopes do not inflate the attachment-free context estimate", () => {
  const encodedImage = "A".repeat(750_000);
  const imageResult =
    `Opened image.\n__MCP_IMAGES__:${JSON.stringify([{ data: encodedImage, mimeType: "image/png" }])}`;
  const local = { source: "local", round_id: 1 };
  const args1 = '{"path":"first.png"}';
  const args2 = '{"path":"second.png"}';
  const assistant: MessageRecord = {
    id: "tool-turn",
    threadId: "t",
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "view-1",
        toolName: "view_image",
        argsText: args1,
        result: imageResult,
        provenance: local,
      },
      {
        type: "tool-call",
        toolCallId: "view-2",
        toolName: "view_image",
        argsText: args2,
        result: imageResult,
        provenance: { ...local, round_id: 2 },
      },
      { type: "text", text: "Both screenshots show the same UI." },
    ] as unknown as MessageRecord["content"],
    createdAt: 1,
  };

  const expectedChars =
    args1.length +
    "Opened image.".length +
    args2.length +
    "Opened image.".length +
    "Both screenshots show the same UI.".length;
  const estimated = estimateMessagesTokenCount([assistant]);

  assert.equal(estimated, Math.round(expectedChars / 4));
  assert.ok(estimated !== null && estimated < 202_752);
});

test("inline image/audio/video data URLs and binary message parts are not counted as text", () => {
  const encoded = "A".repeat(750_000);
  const message = record("1", "user", "", 1);
  message.content = [
    { type: "text", text: `Look at this. data:image/png;base64,${encoded} End.` },
    { type: "image", text: encoded },
    { type: "file", text: `data:video/mp4;base64,${encoded}` },
    { type: "text", text: "And listen: data:audio/webm;base64," + encoded },
  ] as unknown as MessageRecord["content"];

  assert.equal(
    estimateMessagesTokenCount([message]),
    Math.round(("Look at this.  End.".length + "And listen: ".length) / 4),
  );
});


test("a custom-provider exact baseline adds only new text after view_image calls", () => {
  const modelId = "external::custom::vision-model";
  const baseline = record("previous-turn", "assistant", "", 1, undefined, {
    contextUsage: {
      promptTokens: 55_200,
      completionTokens: 0,
      totalTokens: 55_200,
      contextTokens: 55_200,
      cachedTokens: 0,
      modelId,
      messageCount: 1,
      revision: 0,
      exact: true,
    },
  });
  const question = "Please inspect these two screenshots.";
  const user = record("new-user", "user", question, 2);
  const encodedImage = "A".repeat(750_000);
  const imageResult =
    `Opened image.\n__MCP_IMAGES__:${JSON.stringify([{ data: encodedImage, mimeType: "image/png" }])}`;
  const local = { source: "local", round_id: 1 };
  const args1 = '{"path":"first.png"}';
  const args2 = '{"path":"second.png"}';
  const assistant: MessageRecord = {
    id: "new-tools",
    threadId: "t",
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "view-1",
        toolName: "view_image",
        argsText: args1,
        result: imageResult,
        provenance: local,
      },
      {
        type: "tool-call",
        toolCallId: "view-2",
        toolName: "view_image",
        argsText: args2,
        result: imageResult,
        provenance: { ...local, round_id: 2 },
      },
      { type: "text", text: "I inspected both images." },
    ] as unknown as MessageRecord["content"],
    createdAt: 3,
  };

  const expected = 55_200 + Math.round(
    (
      question.length +
      args1.length + "Opened image.".length +
      args2.length + "Opened image.".length +
      "I inspected both images.".length
    ) / 4,
  );
  const usage = branchContextUsage(
    [baseline, user, assistant],
    modelId,
    null,
    null,
  );

  assert.equal(usage?.totalTokens, expected);
  assert.equal(usage?.estimated, true);
  assert.ok((usage?.totalTokens ?? Infinity) < 202_752);
});
