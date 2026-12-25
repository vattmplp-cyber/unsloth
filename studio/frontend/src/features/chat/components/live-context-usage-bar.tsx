// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

"use client";

import type { ComponentProps, FC } from "react";
import { useThrottledLiveGeneration } from "../hooks/use-throttled-live-generation";
import {
  liveContextUsage,
  selectHeaderContextUsage,
} from "../lib/live-generation-stats";
import { useChatRuntimeStore } from "../stores/chat-runtime-store";
import { ContextUsageBar } from "./context-usage-bar";

type BarProps = ComponentProps<typeof ContextUsageBar>;

/** Header reads the same per-thread snapshot as history hydration, plus throttled run progress. */
export const LiveContextUsageBar: FC<BarProps & { liveThreadKey: string }> = ({
  liveThreadKey,
  ...props
}) => {
  // Do not rely on ChatPage's portal props to propagate a store update: read the keyed snapshot here.
  const committed = useChatRuntimeStore((state) =>
    selectHeaderContextUsage(state, liveThreadKey),
  );
  // The header meter is always live; the settled/realtime preference controls optional decode stats elsewhere.
  const live = useThrottledLiveGeneration(liveThreadKey);
  const committedUsed =
    committed?.recountedTokens ??
    committed?.contextTokens ??
    committed?.totalTokens ??
    (liveThreadKey === "__default" ? (props.used ?? 0) : 0);
  const liveUsage = liveContextUsage(live, committedUsed);

  if (liveUsage) {
    return (
      <ContextUsageBar
        {...props}
        used={liveUsage.used}
        promptTokens={liveUsage.promptTokens}
        completionTokens={liveUsage.completionTokens}
        cached={liveUsage.cached}
        cacheWrites={undefined}
        estimated={liveUsage.estimated ?? false}
      />
    );
  }

  const promptTokens = committed?.promptTokens ?? props.promptTokens;
  const completionTokens =
    committed?.contextTokens !== undefined && promptTokens !== undefined
      ? Math.max(0, committed.contextTokens - promptTokens)
      : (committed?.completionTokens ?? props.completionTokens);

  return (
    <ContextUsageBar
      {...props}
      used={
        committed?.recountedTokens ??
        committed?.contextTokens ??
        committed?.totalTokens ??
        props.used
      }
      promptTokens={promptTokens}
      completionTokens={completionTokens}
      cached={committed?.cachedTokens ?? props.cached}
      cacheWrites={committed?.cacheWriteTokens ?? props.cacheWrites}
      estimated={committed?.estimated ?? props.estimated}
    />
  );
};
