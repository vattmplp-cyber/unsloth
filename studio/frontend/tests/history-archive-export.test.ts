// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test from "node:test";

import type * as HistoryArchiveExportModule from "../src/features/settings/api/history-archive-export.ts";
import { readSrcAsync } from "./helpers/kit.ts";
import { loadWithStubs } from "./helpers/module-stubs.ts";

const API_URL = new URL(
  "../src/features/settings/api/history-archive-export.ts",
  import.meta.url,
);
const ENDPOINT = "/api/settings/history-archive/export";
const FILENAME = "history-archive.json";

function makeWorld(response: Response, savedPath?: string) {
  const requests: string[] = [];
  const downloads: { filename: string; content: string; type: string }[] = [];
  const api = loadWithStubs<typeof HistoryArchiveExportModule>(API_URL, {
    "@/features/auth": {
      authFetch: async (url: string) => {
        requests.push(url);
        return response;
      },
    },
    "@/lib/format-fastapi-error": {
      readFastApiError: async () => "History Archive export failed.",
    },
    "@/lib/native-files": {
      downloadBlobStreaming: async (blob: Blob, filename: string) => {
        downloads.push({
          filename,
          content: await blob.text(),
          type: blob.type,
        });
        return savedPath;
      },
    },
  });
  return { api, downloads, requests };
}

test("History Archive export uses authenticated fetch and the shared native/browser download path", async () => {
  const payload = '{"format":"unsloth-history-archive-v1","messages":[]}';
  const savedPath = "C:\\Users\\tester\\Documents\\history-archive.json";
  const world = makeWorld(
    new Response(payload, {
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
    savedPath,
  );

  assert.equal(await world.api.exportHistoryArchive(), savedPath);
  assert.deepEqual(world.requests, [ENDPOINT]);
  assert.equal(world.downloads.length, 1);
  assert.equal(world.downloads[0].filename, FILENAME);
  assert.equal(world.downloads[0].content, payload);
  assert.ok(world.downloads[0].type.includes("application/json"));
});

test("browser-style downloads return no native path but still receive the complete JSON blob", async () => {
  const payload = '{"format":"unsloth-history-archive-v1","messages":[]}';
  const world = makeWorld(
    new Response(payload, {
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );

  assert.equal(await world.api.exportHistoryArchive(), undefined);
  assert.equal(world.downloads[0].filename, FILENAME);
  assert.equal(world.downloads[0].content, payload);
});

test("History Archive export propagates HTTP errors and never starts a download", async () => {
  const world = makeWorld(
    new Response('{"detail":"forbidden"}', {
      status: 403,
      headers: { "content-type": "application/json" },
    }),
  );

  await assert.rejects(
    () => world.api.exportHistoryArchive(),
    /History Archive export failed/,
  );
  assert.deepEqual(world.requests, [ENDPOINT]);
  assert.deepEqual(world.downloads, []);
});

test("History Archive export rejects an outdated HTML backend instead of saving its response", async () => {
  const world = makeWorld(
    new Response("<html>not installed</html>", {
      headers: { "content-type": "text/html" },
    }),
  );

  await assert.rejects(
    () => world.api.exportHistoryArchive(),
    /feature backend may not be installed/,
  );
  assert.deepEqual(world.downloads, []);
});

test("the History Archive UI invokes the authenticated save handler and reports its result", async () => {
  const source = await readSrcAsync(
    "features/settings/components/history-archive-section.tsx",
  );
  assert.match(source, /onClick=\{\(\) => void exportArchive\(\)\}/);
  assert.match(source, /await exportHistoryArchive\(\)/);
  assert.match(source, /isDownloadCancelled\(e\)/);
  assert.match(source, /role="status"/);
  assert.match(source, /role="alert"/);
  assert.doesNotMatch(source, /window\.open\(/);
});
