import type {
  ClassifierApi,
  ClassifierModel,
  ClassifierResult,
  ModelsClassifierOptions,
} from "@earendil-works/pi-ai";

import { advisorJevTimeoutMsRef } from "../config/state.ts";
import { isRecordOf } from "../content-utils.ts";
import type { JsonValue } from "../content-utils.ts";
import {
  normalizeClassifierAnswers,
  normalizedUsage,
} from "./classifier/answers.ts";
import type {
  JevAnswers,
  JevClassifierContext,
  JevClassifierOptions,
  JevClassifierResult,
  JevQuestionSet,
} from "./classifier/types.ts";
import { JevFailure } from "./failure.ts";
import { nativeScreeningQuestions } from "./questions.ts";
import type { JevState } from "./state.ts";

export { normalizeClassifierAnswers } from "./classifier/answers.ts";
export type {
  JevAnswers,
  JevClassifierContext,
  JevClassifierOptions,
  JevClassifierRegistry,
  JevClassifierResult,
  JevQuestionSet,
} from "./classifier/types.ts";

const REF_PATTERN = /^(?<provider>[^/]+)\/(?<modelId>.+)$/u;

export const parseJevClassifierRef = (ref: string) => {
  const match = REF_PATTERN.exec(ref.trim());

  const provider = match?.groups?.provider;
  const modelId = match?.groups?.modelId;

  return provider && modelId ? { modelId, provider } : undefined;
};

const isClassifierModel = (
  model: unknown
): model is ClassifierModel<ClassifierApi> =>
  isRecordOf(model) &&
  model.type === "classifier" &&
  typeof model.provider === "string" &&
  typeof model.id === "string" &&
  typeof model.api === "string" &&
  isRecordOf(model.cost);

const abortError = () =>
  new DOMException("Jev classifier call aborted by the caller.", "AbortError");
const classifyWithinDeadline = async (
  ctx: JevClassifierContext,
  model: ClassifierModel<ClassifierApi>,
  state: JevState,
  questions: JevQuestionSet,
  options: JevClassifierOptions,
  timeoutMs: number
): Promise<ClassifierResult> => {
  const controller = new AbortController();
  const callerSignal = options.signal ?? ctx.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);

  if (callerSignal?.aborted) {
    throw abortError();
  }

  callerSignal?.addEventListener("abort", abortFromCaller, { once: true });

  const timeout = setTimeout(() => {
    controller.abort(new DOMException("Timed out", "TimeoutError"));
  }, timeoutMs);

  const apiOptions: ModelsClassifierOptions = {
    maxRetries: 0,
    signal: controller.signal,
    timeoutMs,
  };

  if (options.apiKey !== undefined) {
    apiOptions.apiKey = options.apiKey;
  }

  let abortListener: (() => void) | undefined;

  try {
    // SAFETY: JevState contains only JSON-compatible, redacted strings and its fixed role field.
    const classification = ctx.modelRegistry.classify(
      model,
      { questions, state: state as Record<string, JsonValue> },
      apiOptions
    );

    const aborted = Promise.withResolvers<never>();
    abortListener = () => {
      aborted.reject(controller.signal.reason ?? abortError());
    };

    controller.signal.addEventListener("abort", abortListener, { once: true });

    const request = Promise.race([classification, aborted.promise]);

    return await request;
  } catch (error) {
    if (callerSignal?.aborted) {
      throw error;
    }

    if (controller.signal.aborted) {
      throw new JevFailure(
        "timeout",
        `Jev classifier timed out after ${timeoutMs}ms.`
      );
    }

    if (error instanceof JevFailure) {
      throw error;
    }

    throw new JevFailure("error", "Jev classifier request failed.");
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);

    if (abortListener) {
      controller.signal.removeEventListener("abort", abortListener);
    }
  }
};

export const classifyWithJev = async (
  ctx: JevClassifierContext,
  ref: string,
  state: JevState,
  questions: JevQuestionSet,
  options: JevClassifierOptions = {}
): Promise<JevClassifierResult> => {
  const parsed = parseJevClassifierRef(ref);

  if (!parsed) {
    throw new JevFailure("malformed", "No Jev classifier is selected.");
  }

  const model = ctx.modelRegistry.findOfType(
    "classifier",
    parsed.provider,
    parsed.modelId
  );

  if (!isClassifierModel(model)) {
    throw new JevFailure("error", `Selected classifier ${ref} is unavailable.`);
  }

  const timeoutMs = Math.max(1, advisorJevTimeoutMsRef);

  const result = await classifyWithinDeadline(
    ctx,
    model,
    state,
    questions,
    options,
    timeoutMs
  );

  const stopped = result.stopReason !== "stop";

  if (stopped) {
    throw new JevFailure(
      "error",
      `Jev classifier stopped: ${result.stopReason}.`
    );
  }

  return {
    // SAFETY: caller questions are built from the fixed Jev policy sets.
    answers: normalizeClassifierAnswers(
      result,
      Object.keys(questions) as (keyof JevAnswers)[]
    ),
    model: `${result.provider}/${result.model}`,
    usage: normalizedUsage(result.usage),
  };
};

export const classifyScreening = (
  ctx: JevClassifierContext,
  ref: string,
  state: JevState,
  options?: JevClassifierOptions
) => classifyWithJev(ctx, ref, state, nativeScreeningQuestions, options);

export const classifyTurnGate = (
  ctx: JevClassifierContext,
  ref: string,
  state: JevState,
  options?: JevClassifierOptions
) =>
  classifyWithJev(
    ctx,
    ref,
    state,
    {
      should_consult: {
        criteria: {
          false:
            "The executor is progressing soundly on work that matches the user's intent; interrupting would add nothing material.",
          true: "The executor is approaching a material decision, repeating a failure, about to claim success without validation, or drifting from the user's intent; a second opinion now would change what happens next.",
        },
        instructions:
          "Should a senior engineering advisor be consulted right now, before the executor continues? Judge from `recent_conversation`.",
        type: "bool",
      },
    },
    options
  );
