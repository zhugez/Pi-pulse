import { stream } from "@earendil-works/pi-ai/compat";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Message,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { splitRef } from "./config/state.ts";
export {
  ADVISOR_STREAM_UPDATE_INTERVAL_MS,
  createCoalescedUpdate,
} from "./model-stream/coalesced-update.ts";
export type {
  CoalescedUpdate,
  CoalescedUpdateScheduler,
} from "./model-stream/coalesced-update.ts";

export interface ResolvedConfiguredModel {
  apiKey?: string;
  env?: Record<string, string>;
  headers?: Record<string, string | null>;
  model: Model<Api>;
  ref: string;
  streamSimple?: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions
  ) => AssistantMessageEventStream;
}

export const resolveConfiguredModel = async (
  ctx: ExtensionContext,
  ref: string | undefined,
  label: string
): Promise<ResolvedConfiguredModel> => {
  if (!ref) {
    throw new Error(`${label} model not configured`);
  }

  const [provider, modelId] = splitRef(ref);
  const lookup: [string, string] = [provider, modelId];
  const model = ctx.modelRegistry.find(...lookup);

  if (!model) {
    throw new Error(`${label} model not found: ${ref}`);
  }

  const { streamSimple } = ctx.modelRegistry;

  if (streamSimple) {
    return {
      model,
      ref,
      streamSimple: streamSimple.bind(ctx.modelRegistry),
    };
  }

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);

  if (!auth.ok) {
    throw new Error(auth.error);
  }

  if (!auth.apiKey) {
    throw new Error(`No API key for ${ref}`);
  }

  return {
    apiKey: auth.apiKey,
    env: auth.env,
    headers: auth.headers,
    model,
    ref,
  };
};

export interface CollectTextStreamOptions {
  messages: Message[];
  onChunk?: (thinking: string, text: string) => void;
  reasoning?: string;
  signal?: AbortSignal;
  systemPrompt: string;
}

export interface CollectedTextStream {
  text: string;
  thinking: string;
  usage?: unknown;
}

const SIMPLE_REASONING_LEVELS: readonly NonNullable<
  SimpleStreamOptions["reasoning"]
>[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

const toSimpleReasoning = (
  effort: string | undefined
): SimpleStreamOptions["reasoning"] => {
  if (effort === undefined || effort === "off") {
    return undefined;
  }

  const level = SIMPLE_REASONING_LEVELS.find(
    (candidate) => candidate === effort
  );

  if (!level) {
    throw new Error(`Unsupported Advisor reasoning level: ${effort}`);
  }

  return level;
};

const createTextEventStream = (
  resolved: ResolvedConfiguredModel,
  options: CollectTextStreamOptions,
  streamModel?: typeof stream
): AssistantMessageEventStream => {
  const context: Context = {
    messages: options.messages,
    systemPrompt: options.systemPrompt,
  };

  if (!streamModel && resolved.streamSimple) {
    return resolved.streamSimple(resolved.model, context, {
      reasoning: toSimpleReasoning(options.reasoning),
      signal: options.signal,
    });
  }

  const streamOptions: NonNullable<Parameters<typeof stream>[2]> = {
    apiKey: resolved.apiKey,
    env: resolved.env,
    headers: resolved.headers,
    reasoning: options.reasoning,
    signal: options.signal,
  };

  if (options.reasoning !== undefined) {
    streamOptions.reasoningEffort = options.reasoning;
  }

  return (streamModel ?? stream)(resolved.model, context, streamOptions);
};

export const collectTextStream = async (
  resolved: ResolvedConfiguredModel,
  options: CollectTextStreamOptions,
  streamModel?: typeof stream
): Promise<CollectedTextStream> => {
  let thinking = "";
  let text = "";
  const eventStream = createTextEventStream(resolved, options, streamModel);

  for await (const event of eventStream) {
    if (event.type === "thinking_delta") {
      thinking += event.delta;
      options.onChunk?.(thinking, text);
    } else if (event.type === "text_delta") {
      text += event.delta;
      options.onChunk?.(thinking, text);
    }
  }

  const response = await eventStream.result();

  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error("Advisor operation cancelled.");
  }

  const lastAssistant = [response].find(
    (message): message is AssistantMessage => message.role === "assistant"
  );

  if (
    lastAssistant?.stopReason === "error" ||
    lastAssistant?.stopReason === "aborted"
  ) {
    throw new Error(
      lastAssistant.errorMessage ??
        `Advisor stream ended with ${lastAssistant.stopReason}.`
    );
  }

  const finalText =
    lastAssistant?.content
      .filter(
        (part): part is { type: "text"; text: string } => part.type === "text"
      )
      .map((part) => part.text)
      .join("\n") || text;

  return {
    text: finalText,
    thinking,
    usage: lastAssistant?.usage,
  };
};
