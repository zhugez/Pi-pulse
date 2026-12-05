import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  effectiveExecutorEffort,
  effectiveExecutorRef,
} from "./child-session.ts";
import { advisorScoutTimeoutMsRef } from "./config/state.ts";
import { collectTextStream, resolveConfiguredModel } from "./model-stream.ts";
import type { ResolvedConfiguredModel } from "./model-stream.ts";
import { reconstructScoutConversation } from "./scout-reconstruct.ts";
import type { ScoutManifest } from "./scout-types.ts";
import type {
  ScoutFallbackCategory,
  ScoutLifecycleEvent,
  ScoutMetrics,
  ScoutOutcome,
  ScoutSelection,
} from "./scout/outcome.ts";
import { parseScoutSelection } from "./scout/selection.ts";
import { streamScoutResponse } from "./scout/stream.ts";
import type { ScoutDependencies } from "./scout/stream.ts";
import { snapshotAdvisorUsage } from "./usage.ts";
import type { AdvisorUsageSnapshot } from "./usage.ts";

export { parseScoutSelection } from "./scout/selection.ts";
export { SCOUT_SYSTEM } from "./scout/stream.ts";
export type {
  ScoutLifecycleEvent,
  ScoutOutcome,
  ScoutSelection,
} from "./scout/outcome.ts";

const defaultDependencies: ScoutDependencies = {
  collect: collectTextStream,
  resolve: resolveConfiguredModel,
};

const AUTH_ERROR_PATTERN = /api key|auth|login|credential/iu;

const baseMetrics = (
  manifest: ScoutManifest,
  startedAt: number
): ScoutMetrics => ({
  availableCount: manifest.availableCount,
  inputBytes: manifest.availableBytes,
  latencyMs: Date.now() - startedAt,
  omittedBeforeScout: manifest.omittedCount,
  selectedCount: 0,
});

const classifyResolutionError = (message: string): ScoutFallbackCategory => {
  if (message.startsWith("Scout model not found:")) {
    return "missing-model";
  }

  if (AUTH_ERROR_PATTERN.test(message)) {
    return "auth-error";
  }

  return "provider-error";
};

export const runAdvisorScout = async (
  ctx: ExtensionContext,
  manifest: ScoutManifest,
  parentSignal?: AbortSignal,
  onEvent?: (event: ScoutLifecycleEvent) => void,
  timeoutMs = advisorScoutTimeoutMsRef,
  dependencies: ScoutDependencies = defaultDependencies
): Promise<ScoutOutcome> => {
  const startedAt = Date.now();

  const publish = (event: ScoutLifecycleEvent) => {
    onEvent?.(event);
  };

  const cancelled = (): ScoutOutcome => {
    publish({ type: "cancelled" });

    return { cancelled: true, ok: false };
  };

  const fallback = (
    category: ScoutFallbackCategory,
    message: string,
    usage?: AdvisorUsageSnapshot
  ): ScoutOutcome => {
    const outcome = {
      category,
      message,
      metrics:
        usage === undefined
          ? baseMetrics(manifest, startedAt)
          : { ...baseMetrics(manifest, startedAt), usage },
      model: effectiveExecutorRef(ctx),
      ok: false as const,
    };

    publish({ outcome, type: "fallback" });

    return outcome;
  };

  if (parentSignal?.aborted) {
    return cancelled();
  }

  const executorModel = effectiveExecutorRef(ctx);
  const executorEffort = effectiveExecutorEffort(ctx);
  let resolved: ResolvedConfiguredModel;

  try {
    resolved = await dependencies.resolve(ctx, executorModel, "Scout");
  } catch (error) {
    if (parentSignal?.aborted) {
      return cancelled();
    }

    const message = error instanceof Error ? error.message : String(error);

    return fallback(classifyResolutionError(message), message);
  }

  if (parentSignal?.aborted) {
    return cancelled();
  }

  publish({ model: executorModel, type: "call" });

  const streamed = await streamScoutResponse(
    dependencies,
    resolved,
    executorModel,
    executorEffort,
    manifest,
    parentSignal,
    timeoutMs,
    publish
  );

  if (!streamed.ok) {
    if (parentSignal?.aborted) {
      return cancelled();
    }

    return fallback(streamed.category, streamed.message);
  }

  if (parentSignal?.aborted) {
    return cancelled();
  }

  let selection: ScoutSelection;

  try {
    selection = parseScoutSelection(streamed.streamed.text, manifest);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return fallback(
      streamed.streamed.text.trim() ? "invalid-selection" : "empty-response",
      message,
      snapshotAdvisorUsage(streamed.streamed.usage)
    );
  }

  const outcome = {
    conversation: reconstructScoutConversation(
      manifest,
      selection.selectedIds,
      selection.synthesis
    ),
    metrics: {
      ...baseMetrics(manifest, startedAt),
      selectedCount: new Set([
        ...selection.selectedIds,
        ...manifest.groups
          .filter((group) => group.required)
          .map((group) => group.id),
      ]).size,
      usage: snapshotAdvisorUsage(streamed.streamed.usage),
    },
    model: executorModel,
    ok: true as const,
    selectedLabels: manifest.groups
      .filter(
        (group) => group.required || selection.selectedIds.includes(group.id)
      )
      .map((group) => group.label),
    selection,
  };

  publish({ outcome, type: "success" });

  return outcome;
};
