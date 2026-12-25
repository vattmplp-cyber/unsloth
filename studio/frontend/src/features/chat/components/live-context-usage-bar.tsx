// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

"use client";

import type { ComponentProps, FC } from "react";
import { useThrottledLiveGeneration } from "../hooks/use-throttled-live-generation";
import { liveContextUsage } from "../lib/live-generation-stats";
import { useChatPreferencesStore } from "../stores/chat-preferences-store";
import { useChatRuntimeStore } from "../stores/chat-runtime-store";
import { ContextUsageBar } from "./context-usage-bar";

type BarProps = ComponentProps<typeof ContextUsageBar>;

/** Settled mode skips optional live decode figures; explicit provider usage still updates the bar. */
export const LiveContextUsageBar: FC<BarProps & { liveThreadKey: string }> = ({
  liveThreadKey,
  ...props
}) => {
  const realtime = useChatPreferencesStore(
    (state) => state.generationStatsUpdates === "realtime",
  );
  // Provider usage is an explicit last-turn context snapshot, not optional decode telemetry.
  // Subscribe directly so it renders in default "settled" mode and bypasses the decode throttle.
  const liveProgress = useChatRuntimeStore(
    (state) => state.liveGenerationByThreadId[liveThreadKey],
  );
  const reported = liveProgress?.settled ? undefined : liveProgress?.contextUsage;
  if (reported) {
    return (
      <ContextUsageBar
        {...props}
        used={reported.used}
        promptTokens={reported.promptTokens}
        completionTokens={reported.completionTokens}
        cached={0}
        cacheWrites={undefined}
        estimated={reported.source === "estimated"}
      />
    );
  }
  return realtime ? (
    <RealtimeContextUsageBar liveThreadKey={liveThreadKey} {...props} />
  ) : (
    <ContextUsageBar {...props} />
  );
};

const RealtimeContextUsageBar: FC<BarProps & { liveThreadKey: string }> = ({
  liveThreadKey,
  ...props
}) => {
  const usage = liveContextUsage(useThrottledLiveGeneration(liveThreadKey));
  if (!usage) return <ContextUsageBar {...props} />;
  return (
    <ContextUsageBar
      {...props}
      used={usage.used}
      promptTokens={usage.promptTokens}
      completionTokens={usage.completionTokens}
      cached={usage.cached}
      cacheWrites={undefined}
      estimated={usage.estimated ?? false}
    />
  );
};
