// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

"use client";

import { ChevronDownStandardIcon } from "@/lib/chevron-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ToolCallMessagePartComponent } from "@assistant-ui/react";
import { stringifyToolResult } from "@/lib/strip-ansi";
import { ToolFallback } from "./tool-fallback";
import { UnmeasuredCollapsibleTrigger } from "@/components/ui/unmeasured-collapsible";

type RecallHistoryArgs = { query?: unknown; scope?: unknown };
type RecallSnippet = {
  role: string;
  created_at: number | string;
  chat_id: string;
  snippet: string;
};

function recallSnippets(value: unknown): RecallSnippet[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed); } catch { return []; }
  }
  if (Array.isArray(parsed)) return parsed.filter(isRecallSnippet);
  if (parsed && typeof parsed === "object" && "results" in parsed) {
    const results = (parsed as { results?: unknown }).results;
    return Array.isArray(results) ? results.filter(isRecallSnippet) : [];
  }
  // Some tool adapters wrap structured output in a text field.
  if (parsed && typeof parsed === "object" && "text" in parsed) {
    return recallSnippets((parsed as { text?: unknown }).text);
  }
  return [];
}

function isRecallSnippet(value: unknown): value is RecallSnippet {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.role === "string" &&
    (typeof item.created_at === "number" || typeof item.created_at === "string") &&
    typeof item.chat_id === "string" &&
    typeof item.snippet === "string";
}

function timestamp(value: number | string): string {
  const numeric = typeof value === "number" ? value : Number(value);
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 1_000_000_000_000 ? numeric * 1000 : numeric)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export const RecallHistoryToolUI: ToolCallMessagePartComponent<RecallHistoryArgs> = ({
  result,
  status,
}) => {
  const snippets = recallSnippets(result);
  const fallbackText = result == null ? "" : stringifyToolResult(result);
  return (
    <ToolFallback.Root defaultOpen={false}>
      <UnmeasuredCollapsibleTrigger
        className="aui-tool-fallback-trigger group/trigger flex w-full cursor-pointer items-center gap-2 text-sm text-trace-foreground transition-colors hover:text-foreground"
      >
        <span className="min-w-0 truncate font-medium">Recalled {snippets.length} snippets</span>
        <HugeiconsIcon
          icon={ChevronDownStandardIcon}
          className="size-3.5 shrink-0 transition-transform duration-200 group-data-[state=closed]/trigger:-rotate-90"
        />
      </UnmeasuredCollapsibleTrigger>
      <ToolFallback.Content>
        {snippets.length ? snippets.map((item, index) => (
          <article key={`${item.chat_id}:${item.created_at}:${index}`} className="min-w-0 space-y-1 rounded-lg bg-muted/40 p-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="font-medium capitalize">{item.role}</span>
              <time>{timestamp(item.created_at)}</time>
              <span className="break-all">chat: {item.chat_id}</span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">{item.snippet}</p>
          </article>
        )) : (
          <p className="whitespace-pre-wrap break-words text-sm">{fallbackText || "No snippets recalled."}</p>
        )}
      </ToolFallback.Content>
    </ToolFallback.Root>
  );
};
