// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

// Plain module so the node test suite can import it without the chat runtime.

export type KnownContextWindowInput = {
  loadedContextLength: number | null;
  // A load in flight still carries the outgoing model's window.
  modelLoading: boolean;
  isExternalModel: boolean;
  residentCheckpoint: string | null | undefined;
};

export function hasKnownContextWindow({
  loadedContextLength,
  modelLoading,
  isExternalModel,
  residentCheckpoint,
}: KnownContextWindowInput): boolean {
  if (modelLoading || isExternalModel) return false;
  if (loadedContextLength == null || loadedContextLength <= 0) return false;
  // undefined means status not read yet, not evicted.
  return residentCheckpoint !== null;
}


export type HeaderContextWindowInput = {
  isExternalModel: boolean;
  cloudContextWindow: number | null | undefined;
  loadedContextLength: number | null | undefined;
  loadedContextKnown: boolean;
  configuredContextWindow: number | null | undefined;
};

function validContextWindow(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** The selected model's window, not the outgoing resident model's stale window. */
export function resolveHeaderContextWindow({
  isExternalModel,
  cloudContextWindow,
  loadedContextLength,
  loadedContextKnown,
  configuredContextWindow,
}: HeaderContextWindowInput): number | null {
  if (isExternalModel) {
    return validContextWindow(cloudContextWindow) ? cloudContextWindow : null;
  }
  if (loadedContextKnown && validContextWindow(loadedContextLength)) {
    return loadedContextLength;
  }
  return validContextWindow(configuredContextWindow)
    ? configuredContextWindow
    : null;
}

export function shouldRenderContextUsageBar({
  enabled,
  singleChat,
  projectChatHasThread,
  hasContextUsage,
  contextWindow,
}: {
  enabled: boolean;
  singleChat: boolean;
  projectChatHasThread: boolean;
  hasContextUsage: boolean;
  contextWindow: number | null | undefined;
}): boolean {
  return (
    enabled &&
    (singleChat || projectChatHasThread) &&
    (hasContextUsage || validContextWindow(contextWindow))
  );
}
