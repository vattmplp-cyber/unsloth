// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { authFetch } from "@/features/auth";
import { readFastApiError } from "@/lib/format-fastapi-error";
import { downloadBlobStreaming } from "@/lib/native-files";

export const HISTORY_ARCHIVE_EXPORT_ENDPOINT =
  "/api/settings/history-archive/export";
export const HISTORY_ARCHIVE_EXPORT_FILENAME = "history-archive.json";

/** Fetch with the active UI session, then use the native Save dialog on Desktop and a browser download on web. */
export async function exportHistoryArchive(): Promise<string | undefined> {
  const response = await authFetch(HISTORY_ARCHIVE_EXPORT_ENDPOINT);
  if (!response.ok) {
    throw new Error(
      await readFastApiError(response, "Could not export History Archive."),
    );
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("json")) {
    throw new Error(
      "History Archive export returned HTML instead of JSON. The feature backend may not be installed; apply the matching backend wheel and restart Studio.",
    );
  }

  return downloadBlobStreaming(
    await response.blob(),
    HISTORY_ARCHIVE_EXPORT_FILENAME,
  );
}
