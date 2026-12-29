import type { AntigravityRouting } from "../types/types.js";

export const PROVIDER_ID = 'antigravity-pool';
export const LEGACY_PROVIDER_ID = 'antigravity';
export const PROVIDER_NAME = 'Antigravity Pool';

/**
 * Public selectable model IDs → backend request model IDs by thinking effort.
 * Used offline and for models that discovery returns without thinking variants.
 */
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
  // The backend serves only the tiered ID; thinkingBudget selects the effort.
  "gemini-3.8-flash": {
    off: "gemini-3.8-flash-tiered",
    routing: {
      minimal: "gemini-3.8-flash-tiered",
      low: "gemini-3.8-flash-tiered",
      medium: "gemini-3.8-flash-tiered",
      high: "gemini-3.8-flash-tiered",
      xhigh: "gemini-3.8-flash-tiered",
    },
    defaultRequestId: "gemini-3.8-flash-tiered",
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

/** Output cap per runtime model family. Requests above the backend limit return 400. */
export function getMaxOutputTokens(runtimeModel: string): number {
  if (runtimeModel.startsWith("claude-")) return 64000;
  if (runtimeModel.startsWith("gpt-oss-")) return 32768;
  if (runtimeModel.startsWith("gemini-3.1-pro") || runtimeModel === "gemini-pro-agent")
    return 65535;
  if (runtimeModel.startsWith("gemini-")) return 65536;
  return 8192;
}
