// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import assert from "node:assert/strict";
import test, { after } from "node:test";
import "sonner"; // Load before installing the storage test’s partial DOM.
import { createServer } from "vite";
import type { ExternalProviderConfig } from "../src/features/chat/external-providers.ts";
import type { ReasoningEffort } from "../src/features/chat/stores/chat-runtime-store.ts";
import { installLocalStorageFake } from "./helpers/kit.ts";

installLocalStorageFake();
Object.assign(window.location, { href: "http://localhost/" });
const vite = await createServer({ server: { middlewareMode: true } });
after(() => vite.close());
const caps = await vite.ssrLoadModule(
  "/src/features/chat/provider-capabilities.ts",
);
const providers = await vite.ssrLoadModule(
  "/src/features/chat/external-providers.ts",
);
const api = await vite.ssrLoadModule("/src/features/chat/api/providers-api.ts");
const sync = await vite.ssrLoadModule(
  "/src/features/chat/sync-external-providers.ts",
);
const routing = await vite.ssrLoadModule(
  "/src/features/chat/utils/chat-title.ts",
);
const reasoning = await vite.ssrLoadModule(
  "/src/features/chat/custom-reasoning.ts",
);

const styles = [
  "reasoning_effort",
  "reasoning",
  "thinking",
  "chat_template_kwargs.enable_thinking",
] as const;
const connection = {
  id: "custom-a",
  providerType: "custom",
  backendProviderType: "custom",
  name: "Gateway",
  baseUrl: "http://localhost:9000/v1",
  models: ["same-model"],
  createdAt: 1,
  updatedAt: 1,
};

for (const style of styles) {
  test(`${style}: opt-in capabilities, generic controls, API and cache round trip`, async () => {
    const config = { enabled: true, style };
    const resolved = caps.getExternalReasoningCapabilities(
      "custom",
      "same-model",
      { reasoningConfig: config },
    );
    const effort = style === "reasoning_effort" || style === "reasoning";
    assert.equal(resolved.supportsReasoning, true);
    assert.equal(resolved.supportsReasoningOff, true);
    assert.equal(resolved.reasoningAlwaysOn, false);
    assert.equal(
      resolved.reasoningStyle,
      effort ? "reasoning_effort" : "enable_thinking",
    );
    if (effort)
      assert.deepEqual(
        [...resolved.reasoningEffortLevels],
        ["none", "low", "medium", "high"],
      );
    for (const level of ["low", "medium", "high"]) {
      assert.deepEqual(
        reasoning.customReasoningRequestFields(config, true, level),
        effort
          ? { reasoning_effort: level }
          : { thinking: { type: "enabled" } },
      );
    }
    assert.deepEqual(
      reasoning.customReasoningRequestFields(config, false, "high"),
      effort
        ? { reasoning_effort: "none" }
        : { thinking: { type: "disabled" } },
    );
    if (effort)
      assert.deepEqual(
        reasoning.customReasoningRequestFields(config, true, "none"),
        { reasoning_effort: "none" },
      );

    const bodies: Record<string, unknown>[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ reasoning_config: config });
    }) as typeof fetch;
    try {
      const created = await api.createProviderConfig({
        providerType: "custom",
        displayName: "Gateway",
        reasoningConfig: config,
      });
      assert.deepEqual(created.reasoning_config, config);
      await api.updateProviderConfig("custom-a", { reasoningConfig: config });
      await api.updateProviderConfig("custom-a", { reasoningConfig: null });
      await api.updateProviderConfig("custom-a", { displayName: "Renamed" });
    } finally {
      globalThis.fetch = original;
    }
    assert.deepEqual(
      bodies.slice(0, 2).map((body) => body.reasoning_config),
      [config, config],
    );
    assert.equal(bodies[2].reasoning_config, null);
    assert.equal("reasoning_config" in bodies[3], false);
    const normalizedConfig = reasoning.normalizeCustomReasoningConfig(config) ?? config;
    providers.saveExternalProviders([
      { ...connection, reasoningConfig: normalizedConfig },
    ]);
    const loaded = providers.loadExternalProviders()[0];
    assert.deepEqual(loaded.reasoningConfig, normalizedConfig);
    assert.deepEqual(
      (
        await routing.buildExternalRoutingFields({
          provider: loaded,
          modelId: "same-model",
          apiKey: "",
        })
      ).provider_reasoning_config,
      normalizedConfig,
    );
  });
}

test("Custom reasoning_effort ignores removed saved choices and respects Off support", () => {
  const config = {
    enabled: true,
    style: "reasoning_effort",
    reasoning_effort_levels: ["minimal", "high"],
  };
  assert.deepEqual(
    reasoning.customReasoningRequestFields(config, true, "removed-provider-tier"),
    { reasoning_effort: "minimal" },
  );
  assert.deepEqual(
    reasoning.customReasoningRequestFields(config, false, "high"),
    {},
  );
  assert.deepEqual(
    reasoning.customReasoningRequestFields({
      ...config,
      reasoning_effort_levels: ["none", "xhigh"],
    }, false, "high"),
    { reasoning_effort: "none" },
  );
});

test("chat reasoning state accepts provider-specific effort strings", () => {
  const providerEffort: ReasoningEffort = "vendor-fast";
  assert.equal(providerEffort, "vendor-fast");
});

test("legacy Custom reasoning_effort config receives the original default ladder", () => {
  assert.deepEqual(
    reasoning.normalizeCustomReasoningConfig({
      enabled: true,
      style: "reasoning_effort",
    })?.reasoning_effort_levels,
    ["none", "low", "medium", "high"],
  );
});

test("Custom effort levels trim, deduplicate, default empty input, and reject non-strings", () => {
  const config = reasoning.normalizeCustomReasoningConfig({
    enabled: true,
    style: "reasoning_effort",
    reasoning_effort_levels: [" none ", "minimal", "", "minimal", "vendor-fast "],
  });
  assert.deepEqual(config?.reasoning_effort_levels, ["none", "minimal", "vendor-fast"]);
  assert.deepEqual(
    reasoning.normalizeCustomReasoningConfig({
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: [" ", ""],
    })?.reasoning_effort_levels,
    ["none", "low", "medium", "high"],
  );
  assert.equal(
    reasoning.normalizeCustomReasoningConfig({
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: ["low", 42],
    }),
    undefined,
  );
  assert.equal(
    reasoning.normalizeCustomReasoningConfig({
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: ["x".repeat(65)],
    }),
    undefined,
  );
});

test("legacy, disabled and malformed Custom contracts fail closed even for known model names/URLs", async () => {
  for (const config of [
    undefined,
    null,
    {},
    { enabled: false, style: "thinking" },
    { enabled: "true", style: "thinking" },
    { enabled: true, style: "unknown" },
    { enabled: true, style: "thinking", extra: 1 },
    [],
    "thinking",
  ]) {
    const resolved = caps.getExternalReasoningCapabilities(
      "custom",
      "openrouter/auto",
      {
        isReasoningProvider: true,
        baseUrl: "https://api.openai.com/v1",
        reasoningConfig: config,
      },
    );
    assert.equal(resolved.supportsReasoning, false);
    assert.deepEqual(
      reasoning.customReasoningRequestFields(config, true, "high"),
      {},
    );
    providers.saveExternalProviders([
      { ...connection, reasoningConfig: config },
    ]);
    const loaded = providers.loadExternalProviders()[0];
    const fields = await routing.buildExternalRoutingFields({
      provider: loaded,
      modelId: "same-model",
      apiKey: "",
    });
    assert.equal("provider_reasoning_config" in fields, false);
  }
  for (const overrides of [
    { backendProviderType: "openai" },
    { apiType: "responses" },
    { decisionsOnly: true },
    { providerType: "vllm" },
  ]) {
    providers.saveExternalProviders([
      {
        ...connection,
        ...overrides,
        reasoningConfig: { enabled: true, style: "thinking" },
      },
    ]);
    assert.equal(
      providers.loadExternalProviders()[0].reasoningConfig,
      undefined,
    );
  }
});

test("switching same-model connections never leaks the contract and server sync is authoritative", async () => {
  const a: ExternalProviderConfig = {
    ...connection,
    reasoningConfig: { enabled: true, style: "reasoning" },
  };
  const b: ExternalProviderConfig = { ...connection, id: "custom-b" };
  const c: ExternalProviderConfig = {
    ...connection,
    id: "custom-c",
    reasoningConfig: { enabled: true, style: "thinking" },
  };
  for (const provider of [a, b, c, b, a]) {
    const resolved = caps.getExternalReasoningCapabilities(
      provider.providerType,
      "same-model",
      { reasoningConfig: provider.reasoningConfig },
    );
    assert.equal(resolved.supportsReasoning, provider !== b);
    const fields = await routing.buildExternalRoutingFields({
      provider,
      modelId: "same-model",
      apiKey: "",
    });
    assert.equal(fields.provider_id, provider.id);
    assert.deepEqual(
      fields.provider_reasoning_config,
      provider.reasoningConfig,
    );
  }
  assert.equal(sync.mergeLocalProviderOptions(a, b).reasoningConfig, undefined);
  const original = globalThis.fetch;
  globalThis.fetch = (async (url) => {
    const path = String(url);
    if (path.includes("/registry")) return Response.json([]);
    if (path.endsWith("/api/providers/"))
      return Response.json([
        {
          id: "custom-a",
          provider_type: "custom",
          display_name: "Gateway",
          base_url: connection.baseUrl,
          is_enabled: true,
          models: ["same-model"],
          available_models: ["same-model"],
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          reasoning_config: null,
        },
        {
          id: "custom-c",
          provider_type: "custom",
          display_name: "Other",
          base_url: connection.baseUrl,
          is_enabled: true,
          models: ["same-model"],
          available_models: ["same-model"],
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          reasoning_config: c.reasoningConfig,
        },
      ]);
    return Response.json({ fetched_at: 1, providers: {} });
  }) as typeof fetch;
  try {
    const synced = await sync.syncExternalProvidersFromBackend([a, c]);
    assert.equal(synced[0].reasoningConfig, undefined);
    assert.deepEqual(synced[1].reasoningConfig, c.reasoningConfig);
  } finally {
    globalThis.fetch = original;
  }
});

test("a confirmed server list clears the saved pick only when its connection is gone", async () => {
  const { useChatRuntimeStore } = await vite.ssrLoadModule(
    "/src/features/chat/stores/chat-runtime-store.ts",
  );
  const runtime = useChatRuntimeStore.getState();
  const checkpoint = "external::anthropic-connection::claude-haiku-4-5";
  const rememberedKey = "unsloth_chat_last_external_checkpoint";
  const disabledAnthropic = {
    id: "anthropic-connection",
    provider_type: "anthropic",
    display_name: "Anthropic",
    base_url: "https://api.anthropic.com",
    is_enabled: false,
    models: ["claude-haiku-4-5"],
    available_models: ["claude-haiku-4-5"],
  };
  let rows = [disabledAnthropic];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url) =>
    Response.json(String(url).endsWith("/api/providers/") ? rows : [])) as typeof fetch;
  try {
    runtime.setCheckpoint(checkpoint, null);
    assert.deepEqual(await sync.syncExternalProvidersFromBackend([]), []);
    assert.equal(useChatRuntimeStore.getState().params.checkpoint, checkpoint);
    assert.equal(window.localStorage.getItem(rememberedKey), checkpoint);

    rows = [];
    assert.deepEqual(await sync.syncExternalProvidersFromBackend([]), []);
    assert.equal(useChatRuntimeStore.getState().params.checkpoint, "");
    assert.equal(window.localStorage.getItem(rememberedKey), null);
  } finally {
    globalThis.fetch = original;
  }
});


test("Custom reasoning config for Save always serializes explicit enabled state and default effort levels", () => {
  assert.deepEqual(
    reasoning.buildCustomReasoningConfigForSave(true, null),
    {
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: ["none", "low", "medium", "high"],
    },
  );
  assert.deepEqual(
    reasoning.buildCustomReasoningConfigForSave(false, {
      enabled: false,
      style: "reasoning",
    }),
    { enabled: false, style: "reasoning" },
  );
  assert.deepEqual(
    reasoning.buildCustomReasoningConfigForSave(true, {
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: ["minimal", "xhigh", "vendor-fast"],
    }),
    {
      enabled: true,
      style: "reasoning_effort",
      reasoning_effort_levels: ["minimal", "xhigh", "vendor-fast"],
    },
  );
});
