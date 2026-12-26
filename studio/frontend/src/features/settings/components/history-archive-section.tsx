// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SettingsSection } from "./settings-section";
import { SettingsRow } from "./settings-row";
import { useChatRuntimeStore } from "@/features/chat/stores/chat-runtime-store";
import { authFetch } from "@/features/auth/api";
import { readFastApiError } from "@/lib/format-fastapi-error";
import { isDownloadCancelled } from "@/lib/native-files";
import { exportHistoryArchive } from "../api/history-archive-export";

type ArchiveSettings = {
  archiveEnabled: boolean;
  archiveOnCompact: boolean;
  stripThinkBeforeIndex: boolean;
  defaultChatMemoryMode: "off" | "this_chat" | "all_chats";
  defaultRecallScope: "current" | "all";
  maxRecallResults: number;
  recallSnippetLength: number;
};
type ArchiveStats = { dbPath: string; sizeBytes: number; archivedMessageCount: number; archivedChatCount: number };
type Match = { chat_id: string; role: string; created_at: number; snippet: string };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  // Use the shared authenticated transport: Desktop's webview origin is tauri://localhost,
  // while the Studio API listens on its dynamically assigned loopback port.
  const response = await authFetch(url, init);
  if (!response.ok) {
    throw new Error(await readFastApiError(response, "History Archive request failed"));
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("json")) {
    throw new Error(
      "History Archive API returned HTML instead of JSON. The feature backend may not be installed; apply the matching backend wheel and restart Studio.",
    );
  }
  return (await response.json()) as T;
}

export function HistoryArchiveSection() {
  const [settings, setSettings] = useState<ArchiveSettings | null>(null);
  const [stats, setStats] = useState<ArchiveStats | null>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"current" | "all">("current");
  const [matches, setMatches] = useState<Match[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const activeChatId = useChatRuntimeStore((state) => state.activeThreadId);
  const refresh = async () => {
    const [s, n] = await Promise.all([
      request<ArchiveSettings>("/api/settings/history-archive/settings"),
      request<ArchiveStats>("/api/settings/history-archive/stats"),
    ]);
    setSettings(s); setStats(n);
  };
  useEffect(() => { void refresh().catch((e: unknown) => setError(String(e))); }, []);
  const save = async (patch: Partial<ArchiveSettings>) => {
    if (!settings) return;
    try {
      const next = await request<ArchiveSettings>("/api/settings/history-archive/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      setSettings(next);
    } catch (e) { setError(String(e)); }
  };
  const search = async () => {
    try {
      const params = new URLSearchParams({ query, scope });
      const result = await request<{ results: Match[] }>(`/api/settings/history-archive/search?${params}`);
      setMatches(result.results);
    } catch (e) { setError(String(e)); }
  };
  const clearCurrentChat = async () => {
    if (!activeChatId) return;
    if (!window.confirm("Delete archived messages for this chat? Learned Memory is not affected.")) return;
    try {
      await request(`/api/settings/history-archive/chat/${encodeURIComponent(activeChatId)}`, { method: "DELETE" });
      setMatches((current) => current.filter((match) => match.chat_id !== activeChatId));
      await refresh();
    } catch (e) { setError(String(e)); }
  };
  const exportArchive = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setError("");
    setNotice("");
    try {
      await exportHistoryArchive();
      setNotice("History Archive exported successfully as history-archive.json.");
    } catch (e) {
      if (!isDownloadCancelled(e)) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setIsExporting(false);
    }
  };
  const reset = async () => {
    if (!window.confirm("Delete every archived conversation message? Learned Memory is not affected.")) return;
    try { await request("/api/settings/history-archive/reset", { method: "POST" }); setMatches([]); await refresh(); }
    catch (e) { setError(String(e)); }
  };
  if (!settings) {
    return (
      <SettingsSection title="History Archive">
        <p
          role={error ? "alert" : "status"}
          className="py-3 text-xs text-muted-foreground"
        >
          {error || "Loading local archive settings…"}
        </p>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="History Archive" description="Local full-text search over messages removed by context compaction. Stored in the shared Studio database.">
      <SettingsRow label="Enable History Archive" description="Allow local indexing and recall of compacted messages.">
        <Switch checked={settings.archiveEnabled} onCheckedChange={(v) => void save({ archiveEnabled: v })} />
      </SettingsRow>
      <SettingsRow label="Archive on Compact" description="Index the exact messages evicted by context fitting.">
        <Switch checked={settings.archiveOnCompact} onCheckedChange={(v) => void save({ archiveOnCompact: v })} />
      </SettingsRow>
      <SettingsRow label="Strip <think> blocks" description="Exclude reasoning traces from the full-text index.">
        <Switch checked={settings.stripThinkBeforeIndex} onCheckedChange={(v) => void save({ stripThinkBeforeIndex: v })} />
      </SettingsRow>
      <SettingsRow label="Default chat memory mode">
        <select className="rounded-md border bg-background px-2 py-1 text-sm" value={settings.defaultChatMemoryMode} onChange={(e) => void save({ defaultChatMemoryMode: e.target.value as ArchiveSettings["defaultChatMemoryMode"] })}>
          <option value="off">Off</option><option value="this_chat">This chat</option><option value="all_chats">All chats</option>
        </select>
      </SettingsRow>
      <SettingsRow label="Default recall scope">
        <select className="rounded-md border bg-background px-2 py-1 text-sm" value={settings.defaultRecallScope} onChange={(e) => void save({ defaultRecallScope: e.target.value as ArchiveSettings["defaultRecallScope"] })}>
          <option value="current">Current chat</option><option value="all">All chats</option>
        </select>
      </SettingsRow>
      <SettingsRow label="Maximum recall results"><Input type="number" min={1} max={10} value={settings.maxRecallResults} onChange={(e) => void save({ maxRecallResults: Math.max(1, Math.min(10, Number(e.target.value))) })} className="w-20" /></SettingsRow>
      <SettingsRow label="Snippet length"><Input type="number" min={150} max={1200} value={settings.recallSnippetLength} onChange={(e) => void save({ recallSnippetLength: Math.max(150, Math.min(1200, Number(e.target.value))) })} className="w-24" /></SettingsRow>
      {stats ? <div className="rounded-md border p-3 text-xs text-muted-foreground break-all">
        <div>Database: {stats.dbPath || "Shared Studio database"}</div>
        <div>Size: {(stats.sizeBytes / 1024).toFixed(1)} KB · {stats.archivedMessageCount} messages · {stats.archivedChatCount} chats</div>
      </div> : null}
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Test archive search" placeholder="Search archived messages…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className="rounded-md border bg-background px-2 text-sm" value={scope} onChange={(e) => setScope(e.target.value as "current" | "all")}><option value="current">Current chat</option><option value="all">All chats</option></select>
        <Button variant="outline" disabled={!query.trim()} onClick={() => void search()}>Search</Button>
        <Button
          variant="outline"
          disabled={!activeChatId}
          title={activeChatId ? "Delete archived messages for the active chat" : "Open a saved chat to clear its archive"}
          onClick={() => void clearCurrentChat()}
        >
          Clear current chat archive
        </Button>
        <Button variant="outline" disabled={isExporting} aria-busy={isExporting} onClick={() => void exportArchive()}>{isExporting ? "Exporting…" : "Export JSON"}</Button>
        <Button variant="destructive" onClick={() => void reset()}>Reset archive</Button>
      </div>
      {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      <div className="max-h-72 space-y-2 overflow-auto">
        {matches.map((match, i) => <article key={`${match.chat_id}-${match.created_at}-${i}`} className="rounded-md border p-2 text-xs">
          <div className="text-muted-foreground">{match.role} · {new Date(match.created_at * 1000).toLocaleString()} · {match.chat_id}</div>
          <p className="whitespace-pre-wrap break-words">{match.snippet}</p>
        </article>)}
      </div>
    </SettingsSection>
  );
}
