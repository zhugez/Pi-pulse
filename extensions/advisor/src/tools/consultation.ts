import { randomUUID } from "node:crypto";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { modelRefs } from "../config/state.ts";
import { loadConfig } from "../config/storage.ts";
import type { GitContextLevel } from "../git.ts";
import { resolveConfiguredModel } from "../model-stream.ts";
import type { ScoutLifecycleEvent } from "../scout.ts";
import type { ConsultationTrigger, GateTrigger } from "../session-state.ts";
import { parseAutomaticDecision } from "./gate-protocol.ts";
import {
  advisorModelAccessReason,
  fallbackSameModelAdvisorNotice,
  sameModelAdvisorDisabled,
  sameModelAdvisorNotice,
} from "./model-access.ts";
import {
	ADVISOR_DECISION_SYSTEM,
	ADVISOR_SYSTEM,
} from "./prompts.ts";
import type { AdvisorConsultationResult, AdvisorGateOutcome } from "./types.ts";
import { AdvisorNoAdviceError, runAdvisorAttempt, runFallbackAdvisorAttempt } from "./consultation/attempts.ts";
import { assertAdvisorFollowUpPrivacy, prepareFollowUp, prepareFreshRequest } from "./consultation/request.ts";
import type { AdvisorFollowUpRequest, AdvisorFollowUpCapture, CollectAdvisorResponseOptions, PreparedAdvisorRequest, CollectedAdvisorResponse } from "./consultation/request.ts";
export { assertAdvisorFollowUpPrivacy };
export type { AdvisorFollowUpRequest, AdvisorFollowUpCapture };

// Re-export preserves the tools facade's historical curation entry point.
export { curateAdvisorConversation } from "../scout-curation.ts";

const collectAdvisorResponse = async (
  options: CollectAdvisorResponseOptions
): Promise<CollectedAdvisorResponse> => {
  const { ctx, signal } = options;
  loadConfig(ctx);
  const primaryModel = options.followUp?.payload.model ?? modelRefs.advisor;

  if (sameModelAdvisorDisabled(ctx, ctx.model, primaryModel)) {
    throw new Error(
      primaryModel === modelRefs.advisor
        ? sameModelAdvisorNotice
        : fallbackSameModelAdvisorNotice
    );
  }

  const accessReason = advisorModelAccessReason(ctx);

  if (accessReason) {
    throw new Error(accessReason);
  }

  let primaryError: Error | undefined;
  let prepared: PreparedAdvisorRequest | undefined;

  let resolvedPrimary:
    Awaited<ReturnType<typeof resolveConfiguredModel>> | undefined;

  try {
    resolvedPrimary = await resolveConfiguredModel(
      ctx,
      primaryModel,
      "Advisor"
    );
  } catch (error) {
    primaryError = error instanceof Error ? error : new Error(String(error));
  }

  if (resolvedPrimary) {
    prepared = options.followUp
      ? prepareFollowUp(options.followUp, options.question, options.ctx)
      : await prepareFreshRequest(options, resolvedPrimary);

    try {
      return await runAdvisorAttempt(
        options,
        prepared,
        resolvedPrimary,
        primaryModel
      );
    } catch (error) {
      primaryError = error instanceof Error ? error : new Error(String(error));
    }
  }

  if (!primaryError) {
    throw new Error("Advisor request failed before an error was recorded.");
  }

  if (signal?.aborted) {
    throw primaryError;
  }

  return runFallbackAdvisorAttempt(
    options,
    primaryModel,
    primaryError,
    prepared
  );
};

export const consultAdvisor = async (
  ctx: ExtensionContext,
  question?: string,
  signal?: AbortSignal,
  onChunk?: (thinking: string, text: string) => void,
  trigger: ConsultationTrigger = "executor-requested",
  gitContext?: GitContextLevel,
  draft?: string,
  includeUntracked?: string[],
  includeTracked?: string[],
  onScout?: (event: ScoutLifecycleEvent) => void,
  currentInvocationId?: string,
  followUp?: AdvisorFollowUpRequest,
  onFollowUpPayload?: AdvisorFollowUpCapture
): Promise<AdvisorConsultationResult> => {
  const result = await collectAdvisorResponse({
    ctx,
    currentInvocationId,
    draft,
    followUp,
    gitContext,
    includeTracked,
    includeUntracked,
    onChunk,
    onScout,
    question,
    signal,
    systemPrompt: ADVISOR_SYSTEM,
  });

  const adviceId = randomUUID();
  const { followUpPayload, ...publicResult } = result;
  onFollowUpPayload?.(adviceId, followUpPayload, followUp?.adviceId);

  return { ...publicResult, adviceId, trigger };
};

export const runAdvisorGate = async (
  ctx: ExtensionContext,
  question: string,
  trigger: GateTrigger = "repeated-tool-call",
  signal?: AbortSignal,
  onChunk?: (thinking: string, text: string) => void,
  onScout?: (event: ScoutLifecycleEvent) => void,
  currentInvocationId?: string
): Promise<AdvisorGateOutcome> => {
  try {
    const result = await collectAdvisorResponse({
      ctx,
      currentInvocationId,
      onChunk,
      onScout,
      question,
      signal,
      systemPrompt: ADVISOR_DECISION_SYSTEM,
    });

    const parsed = parseAutomaticDecision(result.markdown);

    if (!parsed.ok) {
      return { ...parsed, usage: result.usage };
    }

    return {
      ...parsed,
      agentRulesBytes: result.agentRulesBytes,
      model: result.model,
      thinkingText: result.thinkingText,
      trigger,
      usage: result.usage,
    };
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }

    const message = error instanceof Error ? error.message : String(error);

    return {
      category:
        error instanceof AdvisorNoAdviceError
          ? "empty-response"
          : "provider-error",
      message,
      ok: false,
    };
  }
};
