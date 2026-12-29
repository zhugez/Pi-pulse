import type { ProviderModelConfig as PiModelConfig } from "@earendil-works/pi-coding-agent";

/** Antigravity only registers chat models; narrow the pi 1.4 union so reasoning/thinkingLevelMap/maxTokens are addressable. */
export type ProviderModelConfig = Extract<PiModelConfig, { reasoning: boolean }>;

const geminiFlashCost = { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.1 };
const claudeSonnetCost = { input: 3.0, output: 15.0, cacheRead: 0.3, cacheWrite: 3.75 };
const claudeOpusCost = { input: 15.0, output: 75.0, cacheRead: 1.5, cacheWrite: 18.75 };

// A null entry is intentionally hidden by Pi. Do not collapse levels that happen to
// route to the same runtime ID: the UI must reflect the levels the backend advertises.
const thinkingLevelMaps = {
  lowMediumHigh: {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: null,
    max: null,
  },
  lowToXhigh: {
    off: null,
    minimal: null,
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: null,
  },
} satisfies Record<string, ProviderModelConfig["thinkingLevelMap"]>;

/**
 * Offline fallback, and the source of names and prices that discovery does not return.
 * Mirrors `groupedModels` from fetchAvailableModels plus the tiered Gemini 3.8 Flash.
 */
export const ANTIGRAVITY_MODELS: ProviderModelConfig[] = [
  {
    id: "gemini-4-carbon",
    name: "Gemini Carbon (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowMediumHigh,
    input: ["text", "image"],
    cost: { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 4.0 },
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: "gemini-4-neon",
    name: "Gemini Neon (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowToXhigh,
    input: ["text", "image"],
    cost: { input: 3.0, output: 15.0, cacheRead: 0.15, cacheWrite: 3.0 },
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: "gemini-helium",
    name: "Gemini Helium (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowToXhigh,
    input: ["text", "image"],
    cost: { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 1.5 },
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini Hydrogen (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowToXhigh,
    input: ["text", "image"],
    cost: { input: 1.5, output: 7.5, cacheRead: 0.1, cacheWrite: 1.5 },
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: "gemini-3.8-flash",
    name: "Gemini 3.8 Flash (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowMediumHigh,
    input: ["text", "image"],
    cost: geminiFlashCost,
    contextWindow: 1048576,
    maxTokens: 65536,
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5 (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowMediumHigh,
    input: ["text", "image"],
    cost: claudeOpusCost,
    contextWindow: 1000000,
    maxTokens: 64000,
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5 (Antigravity)",
    reasoning: true,
    thinkingLevelMap: thinkingLevelMaps.lowMediumHigh,
    input: ["text", "image"],
    cost: claudeSonnetCost,
    contextWindow: 1000000,
    maxTokens: 64000,
  },
];

export const ANTIGRAVITY_MODEL_ENUM: Record<string, string> = {
  "gemini-4-carbon-high": "MODEL_PLACEHOLDER_M427",
  "gemini-4-carbon-medium": "MODEL_PLACEHOLDER_M437",
  "gemini-4-carbon-low": "MODEL_PLACEHOLDER_M438",
  "gemini-4-neon-xhigh": "MODEL_PLACEHOLDER_M535",
  "gemini-4-neon-high": "MODEL_PLACEHOLDER_M532",
  "gemini-4-neon-medium": "MODEL_PLACEHOLDER_M533",
  "gemini-4-neon-low": "MODEL_PLACEHOLDER_M534",
  "gemini-helium-xhigh": "MODEL_PLACEHOLDER_M559",
  "gemini-helium-high": "MODEL_PLACEHOLDER_M556",
  "gemini-helium-medium": "MODEL_PLACEHOLDER_M557",
  "gemini-helium-low": "MODEL_PLACEHOLDER_M558",
  "gemini-4-hydrogen-xhigh": "MODEL_PLACEHOLDER_M528",
  "gemini-4-hydrogen-high": "MODEL_PLACEHOLDER_M525",
  "gemini-4-hydrogen-medium": "MODEL_PLACEHOLDER_M526",
  "gemini-4-hydrogen-low": "MODEL_PLACEHOLDER_M527",
  "gemini-3.8-flash-tiered": "MODEL_PLACEHOLDER_M322",
  "claude-opus-5-5-high": "MODEL_PLACEHOLDER_M402",
  "claude-opus-5-5-medium": "MODEL_PLACEHOLDER_M401",
  "claude-opus-5-5-low": "MODEL_PLACEHOLDER_M400",
  "claude-sonnet-5-5-high": "MODEL_PLACEHOLDER_M405",
  "claude-sonnet-5-5-medium": "MODEL_PLACEHOLDER_M404",
  "claude-sonnet-5-5-low": "MODEL_PLACEHOLDER_M403",
};
