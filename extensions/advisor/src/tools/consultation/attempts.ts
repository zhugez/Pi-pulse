import { modelRefs, splitRef } from "../../config/state.ts";
import { collectTextStream, resolveConfiguredModel } from "../../model-stream.ts";
import type { ConsultationContext } from "../consult-context.ts";
import {
	advisorModelAccessReason,
	fallbackSameModelAdvisorNotice,
	sameModelAdvisorDisabled,
} from "../model-access.ts";
import { prepareFollowUp, prepareFreshRequest } from "./request.ts";
import type {
  CollectAdvisorResponseOptions,
  CollectedAdvisorResponse,
  PreparedAdvisorRequest,
} from "./request.ts";

/** Thrown when the Advisor produced an empty response body. */
export class AdvisorNoAdviceError extends Error {
  constructor() {
    super("Advisor returned no advice.");
    this.name = "AdvisorNoAdviceError";
  }
}

export const combinedFallbackError = (
  primaryModel: string,
  primaryError: Error,
  fallbackModel: string,
  fallbackError: Error
) =>
  new Error(
    `Advisor model ${primaryModel} failed: ${primaryError.message}. Fallback Advisor model ${fallbackModel} failed: ${fallbackError.message}.`,
    { cause: fallbackError }
  );

export const advisorContextDetails = (context: ConsultationContext | undefined) => ({
  agentRulesBytes: context?.projectRules?.bytes || undefined,
  draftBytes: context?.draftText
    ? Buffer.byteLength(context.draftText, "utf-8")
    : undefined,
  imageBytes:
    context?.images.reduce(
      (sum, item) => sum + Buffer.from(item.image.data, "base64").length,
      0
    ) || undefined,
  imageCount: context?.images.length,
  imageOmissions: context?.imageOmissions || undefined,
  imagePartsSeen: context?.imagePartsSeen || undefined,
  preferenceBytes: context?.preferences?.bytes,
  scout: context?.scout,
  trackedBytes:
    context?.tracked.reduce((sum, item) => sum + item.bytes, 0) || undefined,
  untrackedBytes:
    context?.untracked.reduce((sum, item) => sum + item.bytes, 0) || undefined,
});

export const runAdvisorAttempt = async (
  options: CollectAdvisorResponseOptions,
  prepared: PreparedAdvisorRequest,
  resolved: Awaited<ReturnType<typeof resolveConfiguredModel>>,
  modelRef: string
): Promise<CollectedAdvisorResponse> => {
  const streamed = await collectTextStream(resolved, {
    messages: structuredClone(prepared.messages),
    onChunk: options.onChunk,
    reasoning: modelRefs.advisorEffort,
    signal: options.signal,
    systemPrompt: prepared.systemPrompt,
  });

  const { text: markdown } = streamed;

  if (!markdown.trim()) {
    throw new AdvisorNoAdviceError();
  }

  return {
    ...advisorContextDetails(prepared.context),
    followUp: Boolean(options.followUp),
    followUpPayload: {
      depth: options.followUp ? options.followUp.payload.depth + 1 : 0,
      messages: structuredClone(prepared.messages),
      model: modelRef,
      privacyKey: prepared.privacyKey,
      redacted: prepared.redacted,
      systemPrompt: prepared.systemPrompt,
    },
    markdown,
    model: modelRef,
    thinkingText: streamed.thinking,
    usage: streamed.usage,
  };
};

/** Pi drops a reply that Anthropic hands to another model midway. Returns that other model, so it can be asked directly. */
const handedOverTo = (
  ctx: CollectAdvisorResponseOptions["ctx"],
  primaryModel: string,
  error: Error
): string | undefined => {
  if (!error.message.includes("mid-output model fallback")) {
    return undefined;
  }

  const [provider, id] = splitRef(primaryModel);
  const compat = ctx.modelRegistry.find(provider, id)?.compat;
  const next =
    compat && "allowedFallbackModels" in compat
      ? compat.allowedFallbackModels?.[0]
      : undefined;

  return next && `${next.provider}/${next.model}`;
};

export const runFallbackAdvisorAttempt = async (
  options: CollectAdvisorResponseOptions,
  primaryModel: string,
  primaryError: Error,
  prepared: PreparedAdvisorRequest | undefined
): Promise<CollectedAdvisorResponse> => {
  const { ctx } = options;
  let request = prepared;

  const fallbackModel =
    modelRefs.advisorFallbackModel ??
    handedOverTo(ctx, primaryModel, primaryError);

  if (!fallbackModel) {
    throw primaryError;
  }

  if (fallbackModel === primaryModel) {
    throw combinedFallbackError(
      primaryModel,
      primaryError,
      fallbackModel,
      new Error("fallback is the same model as the primary Advisor")
    );
  }

  if (sameModelAdvisorDisabled(ctx, ctx.model, fallbackModel)) {
    throw combinedFallbackError(
      primaryModel,
      primaryError,
      fallbackModel,
      new Error(fallbackSameModelAdvisorNotice)
    );
  }

  const fallbackAccessReason = advisorModelAccessReason(ctx);

  if (fallbackAccessReason) {
    throw combinedFallbackError(
      primaryModel,
      primaryError,
      fallbackModel,
      new Error(fallbackAccessReason)
    );
  }

  let resolvedFallback: Awaited<ReturnType<typeof resolveConfiguredModel>>;

  try {
    resolvedFallback = await resolveConfiguredModel(
      ctx,
      fallbackModel,
      "Advisor fallback"
    );
  } catch (error) {
    throw combinedFallbackError(
      primaryModel,
      primaryError,
      fallbackModel,
      error instanceof Error ? error : new Error(String(error))
    );
  }

  if (!request) {
    try {
      request = options.followUp
        ? prepareFollowUp(options.followUp, options.question, options.ctx)
        : await prepareFreshRequest(options, resolvedFallback);
    } catch (error) {
      throw combinedFallbackError(
        primaryModel,
        primaryError,
        fallbackModel,
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  try {
    return await runAdvisorAttempt(
      options,
      request,
      resolvedFallback,
      fallbackModel
    );
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }

    throw combinedFallbackError(
      primaryModel,
      primaryError,
      fallbackModel,
      error instanceof Error ? error : new Error(String(error))
    );
  }
};
