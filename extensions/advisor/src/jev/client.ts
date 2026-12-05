import type { EntryType, Fetch, Questions } from "@typesafe-ai/sdk";

import {
  advisorJevModelRef,
  advisorJevPricePerMtokRef,
  advisorJevTimeoutMsRef,
} from "../config/state.ts";
import type { RecordValue } from "../content-utils.ts";
import { redactSecrets } from "../redaction.ts";
import { jevSystemOneEndpoint } from "./base-url.ts";
import {
  buildClientRequest,
  connectionFailure,
  finiteTokens,
  jevStatusFailure,
  MAX_ATTEMPTS,
  openRouterModelId,
  parseJevSuccess,
  RETRY_BACKOFF_MS,
  RETRYABLE_STATUSES,
  sleepWithAbort,
} from "./client/attempt.ts";
import type { AttemptOutcome } from "./client/attempt.ts";
import type { DecisionsQuestion } from "./decisions-client.ts";
import {
  OPENAI_DECISIONS_ENDPOINT,
  OPENAI_DECISIONS_MODEL,
} from "./decisions-client.ts";
import { JevFailureError } from "./failure.ts";
import type { JevCredentials, JevTransportKind } from "./transport.ts";

export { JevFailureError as JevFailure } from "./failure.ts";

interface JevUsage {
  cost?: number;
  inputTokens: number;
  outputTokens: number;
}

export interface JevAskResult {
  answers: RecordValue;
  model: string;
  usage: JevUsage;
}

export interface JevClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: Fetch;
  model: string;
  pricePerMtok?: number;
  timeoutMs: number;
  transport: JevTransportKind;
}

const FIXED_ENDPOINTS: Record<
  Exclude<JevTransportKind, "typesafe-compatible">,
  string
> = {
  "openai-decisions": OPENAI_DECISIONS_ENDPOINT,
  openrouter: "https://openrouter.ai/api/alpha/decisions",
  typesafe: "https://api.typesafe.ai/v1/systemone",
};

/** Shared Jev client with a total deadline, bounded retries, and redacted errors for every provider. */
export class JevClient {
  readonly #apiKey: string;
  readonly #endpoint: string;
  readonly #fetch: Fetch;
  readonly #model: string;
  readonly #pricePerMtok: number | undefined;
  readonly #timeoutMs: number;
  readonly #transport: JevTransportKind;

  constructor({
    apiKey,
    baseUrl,
    fetch,
    model,
    pricePerMtok,
    timeoutMs,
    transport,
  }: JevClientOptions) {
    this.#apiKey = apiKey;

    if (transport === "typesafe-compatible") {
      if (!baseUrl) {
        throw new JevFailureError(
          "malformed",
          "The System One–compatible endpoint has no Base URL."
        );
      }

      this.#endpoint = jevSystemOneEndpoint(baseUrl);
    } else {
      this.#endpoint = FIXED_ENDPOINTS[transport];
    }

    // SAFETY: the bound global fetch satisfies the SDK Fetch signature; binding keeps the receiver correct.
    this.#fetch = fetch ?? (globalThis.fetch.bind(globalThis) as Fetch);

    if (transport === "openai-decisions") {
      this.#model = OPENAI_DECISIONS_MODEL;
    } else if (transport === "openrouter") {
      this.#model = openRouterModelId(model);
    } else {
      this.#model = model;
    }

    this.#pricePerMtok = pricePerMtok;
    this.#timeoutMs = timeoutMs;
    this.#transport = transport;
  }

  async ask(
    state: EntryType,
    questions: Questions,
    signal?: AbortSignal
  ): Promise<JevAskResult> {
    const { body, decisionQuestions } = buildClientRequest(
      this.#transport,
      this.#model,
      state,
      questions
    );

    const deadline = new AbortController();
    const abortFromCaller = () => deadline.abort(signal?.reason);
    signal?.addEventListener("abort", abortFromCaller, { once: true });

    if (signal?.aborted) {
      abortFromCaller();
    }

    let deadlineHit = false;

    const timer = setTimeout(() => {
      deadlineHit = true;
      deadline.abort(new Error("Jev wall-time budget elapsed"));
    }, this.#timeoutMs);

    timer.unref?.();

    try {
      let outcome: AttemptOutcome = {};

      for (let attempt = 1; ; attempt += 1) {
        // The retry loop is bounded to one backoff by the deadline controller.
        outcome = await this.#attempt(body, deadline.signal, decisionQuestions);

        if (
          !outcome.retryable ||
          attempt >= MAX_ATTEMPTS ||
          deadline.signal.aborted
        ) {
          break;
        }

        await sleepWithAbort(deadline.signal, RETRY_BACKOFF_MS);

        if (deadline.signal.aborted) {
          break;
        }
      }

      return this.#settle(outcome, deadlineHit, signal);
    } catch (error) {
      if (signal?.aborted && !deadlineHit) {
        throw error;
      }

      if (error instanceof JevFailureError) {
        throw error;
      }

      const message = redactSecrets(
        error instanceof Error ? error.message : String(error)
      );

      throw deadlineHit
        ? new JevFailureError(
            "timeout",
            `Jev call exceeded its ${this.#timeoutMs} ms wall-time budget.`
          )
        : new JevFailureError("error", message);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortFromCaller);
    }
  }

  #settle(
    outcome: AttemptOutcome,
    deadlineHit: boolean,
    signal: AbortSignal | undefined
  ): JevAskResult {
    if (outcome.answers) {
      return this.#result(outcome);
    }

    if (deadlineHit && outcome.failure?.category !== "auth") {
      throw new JevFailureError(
        "timeout",
        `Jev call exceeded its ${this.#timeoutMs} ms wall-time budget.`
      );
    }

    if (signal?.aborted) {
      throw new Error("Jev call aborted by the caller.");
    }

    if (outcome.failure) {
      throw outcome.failure;
    }

    throw new JevFailureError("error", "Jev call failed.");
  }

  async #attempt(
    body: string,
    signal: AbortSignal,
    decisionQuestions?: DecisionsQuestion[]
  ): Promise<AttemptOutcome> {
    if (signal.aborted) {
      return { retryable: false };
    }

    let response: Response;

    try {
      response = await this.#fetch(this.#endpoint, {
        body,
        headers: {
          authorization: `Bearer ${this.#apiKey}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal,
      });
    } catch (error) {
      if (signal.aborted) {
        return { retryable: false };
      }

      return {
        retryable: true,
        ...connectionFailure(error),
      };
    }

    if (response.ok) {
      return parseJevSuccess(
        response,
        this.#transport,
        this.#model,
        decisionQuestions
      );
    }

    const failure = await jevStatusFailure(response, this.#transport);

    return {
      failure,
      retryable: RETRYABLE_STATUSES.has(response.status),
    };
  }

  #result(outcome: AttemptOutcome): JevAskResult {
    const { usage } = outcome;
    const inputTokens = finiteTokens(usage?.input_tokens);
    const outputTokens = finiteTokens(usage?.output_tokens);
    const price = this.#pricePerMtok ?? advisorJevPricePerMtokRef;

    return {
      answers: outcome.answers ?? {},
      model: outcome.model ?? this.#model,
      usage: {
        cost:
          this.#transport === "openai-decisions"
            ? undefined
            : (inputTokens / 1_000_000) * price,
        inputTokens,
        outputTokens,
      },
    };
  }
}

/** A client wired from resolved credentials; reads the live Jev settings per call. */
export const jevClientFromCredentials = (
  credentials: JevCredentials,
  fetch?: Fetch
): JevClient =>
  new JevClient({
    apiKey: credentials.apiKey,
    baseUrl: credentials.baseUrl,
    fetch,
    model: advisorJevModelRef,
    timeoutMs: advisorJevTimeoutMsRef,
    transport: credentials.transport,
  });
