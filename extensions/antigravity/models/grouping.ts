import type { ProviderModelConfig as PiModelConfig } from "@earendil-works/pi-coding-agent";
import { ThinkingEffort } from "../types/enums.js";
import type { AntigravityRouting, ModelInfoRaw } from "../types/types.js";
import { displayFamily, levelFromDisplayName, modelDisplayName, parseThinkingSuffix } from "./grouping/levels.js";
import { comparePublicModels, familyTemplate, publicModelName } from "./grouping/naming.js";

export { humanizePublicId } from "./grouping/naming.js";

/** Antigravity only registers chat models; narrow the pi 1.4 union so reasoning/thinkingLevelMap/maxTokens are addressable. */
export type ProviderModelConfig = Extract<PiModelConfig, { reasoning: boolean }>;

export type AntigravityCatalog = {
  models: ProviderModelConfig[];
  routing: Record<string, AntigravityRouting>;
};

export type ThinkingLevel = ThinkingEffort;

export type RuntimeGroup = {
  publicId: string;
  variants: Partial<Record<ThinkingLevel, string>>;
  unsuffixed?: string;
  displayNames: string[];
  /** Catalog capability: true/false when advertised, undefined when omitted. */
  supportsThinking?: boolean;
  supportsImages?: boolean;
  contextWindow?: number;
};

const RUNTIME_ALIASES: Record<string, { publicId: string; level: ThinkingLevel }> = {
  "gemini-3-flash-agent": { publicId: "gemini-3.5-flash", level: ThinkingEffort.High },
  "gemini-pro-agent": { publicId: "gemini-3.1-pro", level: ThinkingEffort.High },
};

const PI_LEVELS = [
  ThinkingEffort.Off,
  ThinkingEffort.Minimal,
  ThinkingEffort.Low,
  ThinkingEffort.Medium,
  ThinkingEffort.High,
  ThinkingEffort.Xhigh,
  "max",
] as const;

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function isSelectableRuntimeModelId(id: string): boolean {
  if (!/^(gemini-|claude-|gpt-oss-)/i.test(id) || /\s/.test(id) || /^MODEL_/i.test(id)) {
    return false;
  }
  if (/^(chat_|tab_)/i.test(id)) return false;
  if (/image|nano-banana/i.test(id)) return false;
  // The backend serves Gemini 3.5 Flash Lite under these legacy IDs.
  if (/^gemini-2\.5-flash/i.test(id)) return false;
  if (/-disabled$/i.test(id)) return false;
  return true;
}

export function resolvedCatalog(
  discovered: AntigravityCatalog | undefined,
  current: AntigravityCatalog,
): AntigravityCatalog {
  if (discovered && discovered.models.length > 0) return discovered;
  return current;
}

export function buildAntigravityCatalog(
  rawModels: Record<string, ModelInfoRaw>,
  fallback: AntigravityCatalog,
): AntigravityCatalog {
  const groups = new Map<string, RuntimeGroup>();

  for (const [runtimeId, info] of Object.entries(rawModels)) {
    if (!isSelectableRuntimeModelId(runtimeId)) continue;
    if (info?.isInternal || info?.disabled === true) continue;

    // Prefer `<model>-<level>` when the backend also serves `<model>-tiered-<level>`.
    if (runtimeId.includes("-tiered-") && rawModels[runtimeId.replace("-tiered-", "-")]) continue;

    const displayName = modelDisplayName(info);
    if (runtimeId.endsWith("-tiered")) {
      const baseId = runtimeId.slice(0, -"-tiered".length);
      const group = ensureGroup(groups, baseId);
      absorbMetadata(group, info, displayName);
      if (!group.unsuffixed) group.unsuffixed = runtimeId;
      continue;
    }

    const alias = RUNTIME_ALIASES[runtimeId];
    const suffix = alias ? undefined : parseThinkingSuffix(runtimeId);
    const publicId = alias?.publicId ?? suffix?.baseId.replace(/-tiered$/, "") ?? runtimeId;
    const group = ensureGroup(groups, publicId);
    absorbMetadata(group, info, displayName);

    const level = alias?.level ?? levelFromDisplayName(displayName) ?? suffix?.level;
    if (level) group.variants[level] = runtimeId;
    else group.unsuffixed = runtimeId;
  }

  mergeAgentSingletons(groups);

  if (groups.size === 0) return fallback;

  const models: ProviderModelConfig[] = [];
  const routing: Record<string, AntigravityRouting> = {};

  for (const group of groups.values()) {
    const fallbackModel = fallback.models.find((model) => model.id === group.publicId);
    const fallbackRouting = fallback.routing[group.publicId];
    // Advertised variants win, so new levels and IDs work without a release.
    if (fallbackModel && fallbackRouting && Object.keys(group.variants).length === 0) {
      models.push(fallbackModel);
      routing[group.publicId] = fallbackRouting;
      continue;
    }

    const synthesized = synthesizeModel(group, fallback.models);
    models.push(synthesized.model);
    routing[group.publicId] = synthesized.routing;
  }

  for (const fallbackModel of fallback.models) {
    if (routing[fallbackModel.id]) continue;
    const fallbackRouting = fallback.routing[fallbackModel.id];
    if (!fallbackRouting) continue;
    models.push(fallbackModel);
    routing[fallbackModel.id] = fallbackRouting;
  }

  models.sort(comparePublicModels);
  return { models, routing };
}

function ensureGroup(groups: Map<string, RuntimeGroup>, publicId: string): RuntimeGroup {
  const existing = groups.get(publicId);
  if (existing) return existing;
  const created: RuntimeGroup = {
    publicId,
    variants: {},
    displayNames: [],
  };
  groups.set(publicId, created);
  return created;
}

function absorbMetadata(
  group: RuntimeGroup,
  info: ModelInfoRaw | undefined,
  displayName: string | undefined,
): void {
  if (displayName) group.displayNames.push(displayName);
  if (info?.supportsThinking === true) group.supportsThinking = true;
  else if (info?.supportsThinking === false && group.supportsThinking !== true) {
    group.supportsThinking = false;
  }
  if (typeof info?.maxTokens === "number" && info.maxTokens > 0) {
    group.contextWindow = Math.min(group.contextWindow ?? Infinity, info.maxTokens);
  }
  if (info?.supportsImages === true) group.supportsImages = true;
  if (info?.supportsImages === false && group.supportsImages === undefined) {
    group.supportsImages = false;
  }
}

function mergeAgentSingletons(groups: Map<string, RuntimeGroup>): void {
  for (const [publicId, group] of [...groups.entries()]) {
    if (!publicId.endsWith("-agent")) continue;
    if (Object.keys(group.variants).length > 0) continue;
    const family = displayFamily(group.displayNames[0]);
    if (!family) continue;
    const target = [...groups.values()].find(
      (candidate) =>
        candidate.publicId !== publicId &&
        candidate.displayNames.some((name) => displayFamily(name) === family),
    );
    if (!target || !group.unsuffixed) continue;
    const level = levelFromDisplayName(group.displayNames[0]) ?? ThinkingEffort.High;
    target.variants[level] = group.unsuffixed;
    absorbMetadata(target, { supportsThinking: group.supportsThinking }, group.displayNames[0]);
    groups.delete(publicId);
  }
}

function synthesizeModel(
  group: RuntimeGroup,
  fallbackModels: ProviderModelConfig[],
): { model: ProviderModelConfig; routing: AntigravityRouting } {
  const template =
    fallbackModels.find((model) => model.id === group.publicId) ??
    familyTemplate(group.publicId, fallbackModels);
  const advertisedLevels = advertisedThinkingLevels(group);
  const routing = routingFromVariants(group.publicId, group.variants, group.unsuffixed);
  const supportsImages = group.supportsImages ?? template?.input.includes("image") ?? true;
  const reasoning =
    advertisedLevels.size > 0 ||
    group.supportsThinking === true ||
    (group.supportsThinking === undefined && Boolean(template?.reasoning));
  return {
    model: {
      id: group.publicId,
      name: publicModelName(group),
      reasoning,
      thinkingLevelMap: reasoning ? thinkingLevelMapFromLevels(advertisedLevels) : undefined,
      input: supportsImages ? ["text", "image"] : ["text"],
      cost: template?.cost ?? ZERO_COST,
      contextWindow: group.contextWindow ?? template?.contextWindow ?? 128000,
      maxTokens: template?.maxTokens ?? 8192,
    },
    routing,
  };
}

function advertisedThinkingLevels(group: RuntimeGroup): Set<string> {
  const levels = new Set(Object.keys(group.variants));
  if (levels.size > 0) return levels;
  // Explicit false from the catalog must not grow a fake High control.
  if (group.supportsThinking === false) return levels;
  if (group.supportsThinking === true || group.unsuffixed) {
    levels.add(ThinkingEffort.High);
  }
  return levels;
}

function routingFromVariants(
  publicId: string,
  variants: Partial<Record<ThinkingLevel, string>>,
  unsuffixed?: string,
): AntigravityRouting {
  const defaultRequestId =
    variants[ThinkingEffort.Low] ??
    variants[ThinkingEffort.Minimal] ??
    variants[ThinkingEffort.Medium] ??
    variants[ThinkingEffort.High] ??
    unsuffixed ??
    publicId;

  const pick = (...keys: ThinkingLevel[]): string => {
    for (const key of keys) {
      const id = variants[key];
      if (id) return id;
    }
    return unsuffixed ?? defaultRequestId;
  };

  return {
    off: pick(
      ThinkingEffort.Low,
      ThinkingEffort.Minimal,
      ThinkingEffort.Medium,
      ThinkingEffort.High,
    ),
    routing: {
      minimal: pick(
        ThinkingEffort.Minimal,
        ThinkingEffort.Low,
        ThinkingEffort.Medium,
        ThinkingEffort.High,
      ),
      low: pick(
        ThinkingEffort.Low,
        ThinkingEffort.Minimal,
        ThinkingEffort.Medium,
        ThinkingEffort.High,
      ),
      medium: pick(
        ThinkingEffort.Medium,
        ThinkingEffort.Low,
        ThinkingEffort.High,
        ThinkingEffort.Minimal,
      ),
      high: pick(
        ThinkingEffort.High,
        ThinkingEffort.Medium,
        ThinkingEffort.Low,
        ThinkingEffort.Minimal,
      ),
      xhigh: pick(
        ThinkingEffort.Xhigh,
        ThinkingEffort.High,
        ThinkingEffort.Medium,
        ThinkingEffort.Low,
      ),
    },
    defaultRequestId,
  };
}

function thinkingLevelMapFromLevels(levels: Set<string>): ProviderModelConfig["thinkingLevelMap"] {
  const map: NonNullable<ProviderModelConfig["thinkingLevelMap"]> = {};
  for (const level of PI_LEVELS) {
    map[level] = levels.has(level) ? level : null;
  }
  if (levels.size === 0) map.high = "high";
  return map;
}
