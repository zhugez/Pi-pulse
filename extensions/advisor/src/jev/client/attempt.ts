import type { EntryType, Questions } from "@typesafe-ai/sdk";

import {
  isNumber,
  isRecord,
  isRecordOf,
  isString,
} from "../../content-utils.ts";
import type { JsonValue, RecordValue } from "../../content-utils.ts";
import { redactSecrets } from "../../redaction.ts";
import { buildDecisionsRequest } from "../decisions-client.ts";
import type { DecisionsQuestion } from "../decisions-client.ts";
import {
  normalizeDecisionsResponse,
  parseDecisionsApiResponse,
} from "../decisions-response.ts";
import { JevFailureError } from "../failure.ts";
import type { JevErrorCategory } from "../failure.ts";
import type { JevTransportKind } from "../transport.ts";

/** Per-attempt request, retry, and response handling for JevClient. */
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

export const RETRYABLE_STATUSES = new Set([408, 429, ...range(500, 599)]);
export const RETRY_BACKOFF_MS = 250;
export const MAX_ATTEMPTS = 2;

export const finiteTokens = (value: JsonValue | undefined): number =>
  isNumber(value) && Number.isFinite(value) && value >= 0 ? value : 0;

const errorDetail = (error: JsonValue | undefined): string => {
  if (isString(error)) {
    return error;
  }

  if (isRecordOf(error) && "message" in error) {
    return String(error.message);
  }

  return "";
};

const statusCategory = (status: number): JevErrorCategory => {
  if (status === 401 || status === 403) {
    return "auth";
  }

  if (status === 400 || status === 422) {
    return "malformed";
  }

  return "error";
};

export const openRouterModelId = (model: string) =>
  model.includes("/") ? model : `~typesafe/${model}`;

interface ClientRequest {
  body: string;
  decisionQuestions?: DecisionsQuestion[];
}

export const buildClientRequest = (
  transport: JevTransportKind,
  model: string,
  state: EntryType,
  questions: Questions
): ClientRequest => {
  if (transport === "openai-decisions") {
    const request = buildDecisionsRequest(state, questions);

    return {
      body: JSON.stringify(request),
      decisionQuestions: request.questions,
    };
  }

  return {
    body: JSON.stringify({ model, questions, state }),
  };
};

export interface AttemptOutcome {
  answers?: RecordValue;
  failure?: JevFailureError;
  model?: string;
  retryable?: boolean;
  usage?: { input_tokens?: JsonValue; output_tokens?: JsonValue };
}

export const connectionFailure = <E>(error: E) => {
  const message = redactSecrets(
    error instanceof Error ? error.message : String(error)
  );

  return {
    failure: new JevFailureError(
      "network",
      `Jev connection failed: ${message}`
    ),
  };
};

export const sleepWithAbort = (
  signal: AbortSignal,
  ms: number
): Promise<void> => {
  if (signal.aborted) {
    return Promise.resolve();
  }

  // oxlint-disable-next-line promise/avoid-new -- unref-ed abortable retry timer cannot be expressed with async/await.
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
};

export const jevStatusFailure = async (
  response: Response,
  transport: JevTransportKind
): Promise<JevFailureError> => {
  let detail = "";

  try {
    const parsed: unknown = await response.json();
    const error = isRecord(parsed) ? parsed.error : undefined;
    detail = errorDetail(error);
  } catch {
    detail = "";
  }

  const message = redactSecrets(
    `Jev ${transportLabel(transport)} request failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}.`
  );

  return new JevFailureError(statusCategory(response.status), message);
};

const transportLabel = (transport: JevTransportKind): string => {
  if (transport === "openrouter") {
    return "OpenRouter";
  }

  if (transport === "openai-decisions") {
    return "OpenAI Decisions";
  }

  return transport === "typesafe" ? "TypeSafe" : "endpoint";
};

export const parseJevSuccess = async (
  response: Response,
  transport: JevTransportKind,
  model: string,
  decisionQuestions?: DecisionsQuestion[]
): Promise<AttemptOutcome> => {
  if (transport === "openai-decisions") {
    const normalized = normalizeDecisionsResponse(
      await parseDecisionsApiResponse(response),
      decisionQuestions ?? []
    );

    return {
      answers: normalized.answers,
      model: normalized.model,
      usage: {
        input_tokens: normalized.usage.inputTokens,
        output_tokens: normalized.usage.outputTokens,
      },
    };
  }

  let parsed: unknown;

  try {
    parsed = await response.json();
  } catch (error) {
    return {
      failure: new JevFailureError(
        "malformed",
        `Jev response was not JSON: ${redactSecrets(error instanceof Error ? error.message : String(error))}`
      ),
    };
  }

  if (!isRecord(parsed) || !isRecord(parsed.answers)) {
    return {
      failure: new JevFailureError(
        "malformed",
        "Jev response did not include an answers object."
      ),
    };
  }

  return {
    answers: parsed.answers,
    model: isString(parsed.model) ? parsed.model : model,
    usage: isRecordOf(parsed.usage)
      ? {
          input_tokens: parsed.usage.input_tokens,
          output_tokens: parsed.usage.output_tokens,
        }
      : undefined,
  };
};
