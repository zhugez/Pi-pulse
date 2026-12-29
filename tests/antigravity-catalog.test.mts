import assert from "node:assert/strict";
import test from "node:test";
import { normalizeModelFamily } from "../extensions/antigravity/auth/accounts.ts";
import { assertSafeImageModel } from "../extensions/antigravity/image/image.ts";
import { buildAntigravityCatalog } from "../extensions/antigravity/models/grouping.ts";
import {
  ANTIGRAVITY_MODEL_ENUM,
  ANTIGRAVITY_MODELS,
  ANTIGRAVITY_ROUTING,
} from "../extensions/antigravity/models/models.ts";

const fallback = { models: ANTIGRAVITY_MODELS, routing: ANTIGRAVITY_ROUTING };

test("every offline model routes to a runtime ID with a known enum", () => {
  assert.deepEqual(ANTIGRAVITY_MODELS.map((m) => m.id).sort(), Object.keys(ANTIGRAVITY_ROUTING).sort());
  for (const [id, { off, routing, defaultRequestId }] of Object.entries(ANTIGRAVITY_ROUTING)) {
    for (const runtimeId of [off, defaultRequestId, ...Object.values(routing ?? {})]) {
      assert.ok(runtimeId && ANTIGRAVITY_MODEL_ENUM[runtimeId], `${id} -> ${runtimeId}`);
    }
  }
});

test("discovery folds level and tiered IDs into one model and prefers live metadata", () => {
  const variants = (id: string, name: string, levels: string[], maxTokens: number) =>
    Object.fromEntries(
      levels.map((level) => [
        `${id}-${level.toLowerCase()}`,
        { displayName: `${name} (${level})`, supportsThinking: true, supportsImages: true, maxTokens },
      ]),
    );
  const { models, routing } = buildAntigravityCatalog(
    {
      ...variants("gemini-helium-tiered", "Gemini Helium", ["High", "XHigh"], 1),
      ...variants("gemini-helium", "Gemini Helium", ["Low", "Medium", "High", "XHigh"], 2_000_000),
      ...variants("gemini-4-carbon", "Gemini Carbon", ["Low", "Medium", "High", "XHigh"], 1048576),
      "gemini-3.8-flash-tiered": { supportsThinking: true },
      "gemini-nano-banana-3": { displayName: "Nano Banana 3" },
    },
    fallback,
  );

  assert.deepEqual(models.map((m) => m.id).sort(), ANTIGRAVITY_MODELS.map((m) => m.id).sort());
  const helium = models.find((m) => m.id === "gemini-helium");
  assert.equal(helium?.name, "Gemini Helium (Antigravity)");
  assert.equal(helium?.contextWindow, 2_000_000);
  assert.equal(helium?.thinkingLevelMap?.xhigh, "xhigh");
  assert.equal(helium?.cost.input, 1.5);
  assert.equal(routing["gemini-helium"]?.routing?.high, "gemini-helium-high");
  assert.equal(routing["gemini-helium"]?.routing?.xhigh, "gemini-helium-xhigh");
  // Carbon has no xhigh offline; the live catalog adds it.
  assert.equal(routing["gemini-4-carbon"]?.routing?.xhigh, "gemini-4-carbon-xhigh");
  assert.equal(routing["gemini-3.8-flash"]?.routing?.low, "gemini-3.8-flash-tiered");
  assert.equal(models.find((m) => m.id === "gemini-3.8-flash")?.thinkingLevelMap?.medium, "medium");
});

test("discovery keeps tiered-only levels, ignores bad context sizes and hides legacy aliases", () => {
  const { models, routing } = buildAntigravityCatalog(
    {
      "gemini-9-xenon-tiered-high": { displayName: "Gemini Xenon (High)", maxTokens: 500_000 },
      "gemini-9-xenon-low": { displayName: "Gemini Xenon (Low)", maxTokens: 0 },
      "gemini-2.5-flash-lite": { displayName: "Gemini 3.5 Flash Lite" },
    },
    fallback,
  );
  assert.equal(models.find((m) => m.id === "gemini-9-xenon")?.contextWindow, 500_000);
  assert.equal(routing["gemini-9-xenon"]?.routing?.high, "gemini-9-xenon-tiered-high");
  assert.ok(!models.some((m) => /tiered|2\.5/.test(m.id)));
});

test("xhigh and tiered runtime IDs share the family used for account support", () => {
  for (const id of ["gemini-helium-xhigh", "gemini-helium-tiered-high", "gemini-helium-tiered"]) {
    assert.equal(normalizeModelFamily(id), "gemini-helium");
  }
});

test("Nano Banana 3 is accepted as an image model", () => {
  assert.equal(assertSafeImageModel("gemini-nano-banana-3"), "gemini-nano-banana-3");
  assert.throws(() => assertSafeImageModel("gemini-helium"));
});
