import type { AntigravityModelConfig, AntigravityRouting } from "../types/types.ts";
import { ThinkingEffort } from "../types/enums.ts";
import type { AntigravityCatalog } from "./grouping.ts";

/** Kept from the pooled OAuth provider so saved model selections keep working. */
export const PROVIDER_ID = "antigravity-pool";
export const PROVIDER_NAME = "Antigravity";

/**
 * Antigravity serves every turn from one stateful ACP session. A side turn that
 * reuses the session's model (omp's `title-fork`, recaps, predictions, …) sends
 * its `session/prompt` while the main turn still owns the session, so the CLI
 * answers `the running prompt is being cancelled; wait for it to finish, then
 * send this prompt again`. Tell hosts that read `sideTurnCache` that forked side
 * turns cannot share this transport's cache.
 */
export const ANTIGRAVITY_SIDE_TURN_CACHE = "never" as const;

/** Public model IDs to agy runtime IDs by thinking effort, until agy reports its own list. */
export const ANTIGRAVITY_ROUTING: Record<string, AntigravityRouting> = {
  "gemini-4-carbon": {
    off: "gemini-4-carbon-low",
    routing: {
      minimal: "gemini-4-carbon-low",
      low: "gemini-4-carbon-low",
      medium: "gemini-4-carbon-medium",
      high: "gemini-4-carbon-high",
      xhigh: "gemini-4-carbon-high",
    },
    defaultRequestId: "gemini-4-carbon-low",
  },
  "gemini-4-neon": {
    off: "gemini-4-neon-low",
    routing: {
      minimal: "gemini-4-neon-low",
      low: "gemini-4-neon-low",
      medium: "gemini-4-neon-medium",
      high: "gemini-4-neon-high",
      xhigh: "gemini-4-neon-xhigh",
    },
    defaultRequestId: "gemini-4-neon-low",
  },
  "gemini-helium": {
    off: "gemini-helium-low",
    routing: {
      minimal: "gemini-helium-low",
      low: "gemini-helium-low",
      medium: "gemini-helium-medium",
      high: "gemini-helium-high",
      xhigh: "gemini-helium-xhigh",
    },
    defaultRequestId: "gemini-helium-low",
  },
  "gemini-4-hydrogen": {
    off: "gemini-4-hydrogen-low",
    routing: {
      minimal: "gemini-4-hydrogen-low",
      low: "gemini-4-hydrogen-low",
      medium: "gemini-4-hydrogen-medium",
      high: "gemini-4-hydrogen-high",
      xhigh: "gemini-4-hydrogen-xhigh",
    },
    defaultRequestId: "gemini-4-hydrogen-low",
  },
  "claude-opus-5-5": {
    off: "claude-opus-5-5-low",
    routing: {
      minimal: "claude-opus-5-5-low",
      low: "claude-opus-5-5-low",
      medium: "claude-opus-5-5-medium",
      high: "claude-opus-5-5-high",
      xhigh: "claude-opus-5-5-high",
    },
    defaultRequestId: "claude-opus-5-5-low",
  },
  "claude-sonnet-5-5": {
    off: "claude-sonnet-5-5-low",
    routing: {
      minimal: "claude-sonnet-5-5-low",
      low: "claude-sonnet-5-5-low",
      medium: "claude-sonnet-5-5-medium",
      high: "claude-sonnet-5-5-high",
      xhigh: "claude-sonnet-5-5-high",
    },
    defaultRequestId: "claude-sonnet-5-5-low",
  },
};

// A null entry is intentionally hidden by Pi.
const lowMediumHigh = {
  off: null,
  minimal: null,
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: null,
  max: null,
} satisfies AntigravityModelConfig["thinkingLevelMap"];
const lowToXhigh = { ...lowMediumHigh, xhigh: "xhigh" };

/**
 * Offline fallback, and the source of prices and limits that agy models does not return.
 * Prices are USD per million tokens. Gemini bills cache storage per hour, so cacheWrite uses the input rate.
 */
export const ANTIGRAVITY_MODELS: AntigravityModelConfig[] = [
  {
    id: "gemini-4-carbon",
    name: "Gemini Carbon",
    reasoning: true,
    thinkingLevelMap: lowMediumHigh,
    input: ["text", "image"],
    cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 4 },
    contextWindow: 1048576,
    maxTokens: 262144,
  },
  {
    id: "gemini-4-neon",
    name: "Gemini Neon",
    reasoning: true,
    thinkingLevelMap: lowToXhigh,
    input: ["text", "image"],
    cost: { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 3 },
    contextWindow: 1048576,
    maxTokens: 262144,
  },
  {
    id: "gemini-helium",
    name: "Gemini Helium",
    reasoning: true,
    thinkingLevelMap: lowToXhigh,
    input: ["text", "image"],
    cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.5 },
    contextWindow: 1048576,
    maxTokens: 262144,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini Hydrogen",
    reasoning: true,
    thinkingLevelMap: lowToXhigh,
    input: ["text", "image"],
    cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.5 },
    contextWindow: 1048576,
    maxTokens: 262144,
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    reasoning: true,
    thinkingLevelMap: lowMediumHigh,
    input: ["text", "image"],
    cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    contextWindow: 1000000,
    maxTokens: 128000,
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    reasoning: true,
    thinkingLevelMap: lowMediumHigh,
    input: ["text", "image"],
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    contextWindow: 1000000,
    maxTokens: 128000,
  },
];

let currentModels: AntigravityModelConfig[] = ANTIGRAVITY_MODELS;
let currentRouting: Record<string, AntigravityRouting> = { ...ANTIGRAVITY_ROUTING };

export function getCurrentAntigravityCatalog(): AntigravityCatalog {
  return { models: currentModels, routing: currentRouting };
}

/** Stamp every model of a catalog with the transport's side-turn capability. */
export function stampSideTurnCache(
  models: readonly AntigravityModelConfig[],
): AntigravityModelConfig[] {
  return models.map((model) => ({ ...model, sideTurnCache: ANTIGRAVITY_SIDE_TURN_CACHE }));
}

export function applyAntigravityCatalog(catalog: AntigravityCatalog): void {
  currentModels = catalog.models;
  currentRouting = catalog.routing;
}

/** Resolve public model id + thinking effort to Antigravity runtime model id. */
export function getAntigravityRequestModelId(modelId: string, effort: string | undefined): string {
  // A selected model can outlive a catalog refresh (for example in a resumed
  // session). Do not resurrect a retired route from the bootstrap catalog.
  if (
    currentModels !== ANTIGRAVITY_MODELS &&
    !currentRouting[modelId] &&
    ANTIGRAVITY_ROUTING[modelId]
  ) {
    throw new Error(
      `Antigravity model ${modelId} is absent from the current catalog. Next: run /antigravity.refresh and select an available model.`,
    );
  }
  const r = currentRouting[modelId];
  if (!r) return modelId;

  if (effort === undefined || effort === "off") {
    return r.off ?? r.routing?.minimal ?? r.routing?.low ?? r.defaultRequestId ?? modelId;
  }

  const effortKey = effort as ThinkingEffort;
  if (effortKey === ThinkingEffort.Xhigh) {
    return (
      r.routing?.xhigh ??
      r.routing?.high ??
      r.routing?.low ??
      r.routing?.minimal ??
      r.off ??
      r.defaultRequestId ??
      modelId
    );
  }

  return (
    r.routing?.[effortKey] ??
    r.routing?.low ??
    r.routing?.minimal ??
    r.off ??
    r.defaultRequestId ??
    modelId
  );
}
