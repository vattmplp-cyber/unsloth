// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { ChatMemorySection } from "../components/chat-memory-section";
import { HistoryArchiveSection } from "../components/history-archive-section";

export function MemoryTab() {
  return (
    <div className="settings-page">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold font-heading">Memory</h1>
      </header>
      <ChatMemorySection />
      <HistoryArchiveSection />
    </div>
  );
}
