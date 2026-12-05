import { setLastMatchedModelDebug } from "../diagnostics/diagnostics.js";
import type { DynamicModelInfo } from "../types/types.js";
import { asString, escapeRegExp, isRecord } from "../utils/util.js";
import { registerModelEnum } from "../models/models.js";

export function collectModelLabels(value: unknown, out: string[] = []): string[] {
  if (!value || out.length > 50) return out;
  if (typeof value === "string") {
    if (/gemini|claude|gpt-oss/i.test(value)) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectModelLabels(item, out);
    return out;
  }
  if (isRecord(value)) {
    for (const key of ["id", "name", "label", "displayName", "model", "modelId"]) {
      collectModelLabels(value[key], out);
    }
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object") collectModelLabels(nested, out);
    }
  }
  return out;
}

function summarizeModelCandidate(value: unknown): string {
  if (!isRecord(value)) return String(value ?? "none");
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (/token|auth|credential|secret|email/i.test(key)) continue;
    if (raw === null || ["string", "number", "boolean"].includes(typeof raw)) out[key] = raw;
    else if (Array.isArray(raw)) out[key] = `[array:${String(raw.length)}]`;
    else if (isRecord(raw)) {
      out[key] = `{${Object.keys(raw).slice(0, 12).join(",")}}`;
    }
  }
  return JSON.stringify(out).slice(0, 1200);
}

/** Runtime ids look like gemini-*, claude-*, gpt-oss-*, never MODEL_PLACEHOLDER_* enums. */
export function isUsableRuntimeModelId(id: string): boolean {
  return (
    /^(gemini-|claude-|gpt-oss-)/i.test(id) &&
    !/\s/.test(id) &&
    !/^MODEL_/i.test(id) &&
    !/-disabled$/i.test(id)
  );
}

function buildModelMatchRegex(requestedId: string): RegExp {
  const req = requestedId.toLowerCase();
  // Display names from fetchAvailableModels (keys are the real runtime ids):
  //   gemini-4-argon-low         → "Gemini 4 Argon (Low)"
  //   gemini-4-argon-medium      → "Gemini 4 Argon (Medium)"
  //   gemini-4-argon-high        → "Gemini 4 Argon (High)"
  //   gemini-3.8-flash-low       → "Gemini 3.8 Flash (Low)"
  //   gemini-3.8-flash-medium    → "Gemini 3.8 Flash (Medium)"
  //   gemini-3.8-flash-high      → "Gemini 3.8 Flash (High)"
  //   gemini-3.7-flash-low       → "Gemini 3.7 Flash (Low)"
  //   gemini-3.7-flash-medium    → "Gemini 3.7 Flash (Medium)"
  //   gemini-3.7-flash-high      → "Gemini 3.7 Flash (High)"
  //   gemini-3.6-flash-low       → "Gemini 3.6 Flash (Low)"
  //   gemini-3.6-flash-medium    → "Gemini 3.6 Flash (Medium)"
  //   gemini-3.6-flash-high      → "Gemini 3.6 Flash (High)"
  //   gemini-3.5-flash-extra-low → "Gemini 3.5 Flash (Low)"
  //   gemini-3.5-flash-low       → "Gemini 3.5 Flash (Medium)"
  //   gemini-3-flash-agent       → "Gemini 3.5 Flash (High)"
  if (req === "gemini-4-argon-low") return /gemini[- ]4[- ]argon \(low\)/i;
  if (req === "gemini-4-argon-medium") return /gemini[- ]4[- ]argon \(medium\)/i;
  if (req === "gemini-4-argon-high" || req === "gemini-4-argon")
    return /gemini[- ]4[- ]argon \(high\)/i;
  if (req === "gemini-3.8-flash-low") return /gemini[- ]3\.8[- ]flash \(low\)/i;
  if (req === "gemini-3.8-flash-medium") return /gemini[- ]3\.8[- ]flash \(medium\)/i;
  if (req === "gemini-3.8-flash-high") return /gemini[- ]3\.8[- ]flash \(high\)/i;
  if (req === "gemini-3.7-flash-low") return /gemini[- ]3\.7[- ]flash \(low\)/i;
  if (req === "gemini-3.7-flash-medium") return /gemini[- ]3\.7[- ]flash \(medium\)/i;
  if (req === "gemini-3.7-flash-high") return /gemini[- ]3\.7[- ]flash \(high\)/i;
  if (req === "gemini-3.6-flash-low") return /gemini[- ]3\.6[- ]flash \(low\)/i;
  if (req === "gemini-3.6-flash-medium") return /gemini[- ]3\.6[- ]flash \(medium\)/i;
  if (req === "gemini-3.6-flash-high") return /gemini[- ]3\.6[- ]flash \(high\)/i;
  if (req === "gemini-3.5-flash-extra-low") return /gemini[- ]3\.5[- ]flash \(low\)/i;
  if (req === "gemini-3.5-flash-low" || req === "gemini-3.5-flash-medium")
    return /gemini[- ]3\.5[- ]flash \(medium\)/i;
  if (req === "gemini-3.5-flash-high" || req === "gemini-3-flash-agent")
    return /gemini[- ]3\.5[- ]flash \(high\)/i;
  if (req === "claude-opus-5-5-low") return /claude.*opus.*5\.5 \(low\)/i;
  if (req === "claude-opus-5-5-medium") return /claude.*opus.*5\.5 \(medium\)/i;
  if (req === "claude-opus-5-5-high") return /claude.*opus.*5\.5 \(high\)/i;
  if (req.includes("claude-opus-5-5")) return /claude.*opus.*5\.5/i;
  if (req === "claude-sonnet-5-5-low") return /claude.*sonnet.*5\.5 \(low\)/i;
  if (req === "claude-sonnet-5-5-medium") return /claude.*sonnet.*5\.5 \(medium\)/i;
  if (req === "claude-sonnet-5-5-high") return /claude.*sonnet.*5\.5 \(high\)/i;
  if (req.includes("claude-sonnet-5-5")) return /claude.*sonnet.*5\.5/i;
  if (req.includes("claude-opus-4-6")) return /claude.*opus.*4\.6/i;
  if (req.includes("claude-sonnet-4-6")) return /claude.*sonnet.*4\.6/i;
  if (req.includes("gpt-oss-120b")) return /gpt.*oss.*120b/i;
  if (req === "gemini-3.1-pro-low") return /gemini[- ]3\.1[- ]pro \(low\)/i;
  if (req === "gemini-3.1-pro-high" || req === "gemini-pro-agent")
    return /gemini[- ]3\.1[- ]pro \(high\)/i;
  const escaped = escapeRegExp(req).replace(/\\-/g, "[- ]");
  return new RegExp(escaped, "i");
}

function dynamicModelFromInfo(modelId: string, info: unknown): DynamicModelInfo {
  if (!isRecord(info)) return { id: modelId };
  setLastMatchedModelDebug(summarizeModelCandidate({ modelId, ...info }));
  const experiments = Array.isArray(info.modelExperiments)
    ? info.modelExperiments.filter((item): item is string => typeof item === "string")
    : undefined;
  const modelEnum = asString(info.model);
  if (modelEnum) {
    registerModelEnum(modelId, modelEnum);
  }
  return {
    id: modelId,
    experiments,
    apiProvider: asString(info.apiProvider),
    modelProvider: asString(info.modelProvider),
    model: modelEnum,
  };
}

/**
 * Resolve a requested runtime model against fetchAvailableModels payload.
 * The real runtime ids are the keys of `data.models`; the nested `model` field is often
 * a MODEL_PLACEHOLDER_* enum that 404s on streamGenerateContent.
 */
export function findDynamicModel(value: unknown, requestedId: string): DynamicModelInfo | undefined {
  if (!value) return undefined;

  if (isRecord(value) && isRecord(value.models)) {
    const modelsMap = value.models;
    const directInfo = modelsMap[requestedId];
    if (
      isUsableRuntimeModelId(requestedId) &&
      requestedId in modelsMap &&
      !(isRecord(directInfo) && directInfo.disabled === true)
    ) {
      return dynamicModelFromInfo(requestedId, directInfo);
    }

    const targetRegex = buildModelMatchRegex(requestedId);
    for (const [modelId, info] of Object.entries(modelsMap)) {
      if (!isUsableRuntimeModelId(modelId)) continue;
      if (isRecord(info) && info.disabled === true) continue;
      if (targetRegex.test(modelId)) return dynamicModelFromInfo(modelId, info);
      if (isRecord(info)) {
        const label = info.label ?? info.displayName ?? info.name;
        if (typeof label === "string" && targetRegex.test(label)) {
          return dynamicModelFromInfo(modelId, info);
        }
      }
    }
    return undefined;
  }

  const targetRegex = buildModelMatchRegex(requestedId);

  if (typeof value === "string") {
    return targetRegex.test(value) && isUsableRuntimeModelId(value) ? { id: value } : undefined;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findDynamicModel(item, requestedId);
      if (found) return found;
    }
    return undefined;
  }
  if (isRecord(value)) {
    for (const nested of Object.values(value)) {
      if (nested && typeof nested === "object") {
        const found = findDynamicModel(nested, requestedId);
        if (found) return found;
      }
    }
  }
  return undefined;
}
