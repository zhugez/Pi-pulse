import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import { runWithDiagnostics } from "../diagnostics/diagnostics.js";
import { ANTIGRAVITY_API, type AntigravityStreamOptions } from "../types/types.js";
import { runAntigravityStream } from "./run-stream.js";

export { ANTIGRAVITY_API };
export { convertMessages } from "./convert-messages.js";
export { friendlyAntigravityError } from "./errors.js";
export {
  fetchWithHeaderDeadline,
  streamHeaderTimeoutMs,
  streamStallTimeoutMs,
} from "./fetch-deadline.js";
export { buildRequest } from "./request.js";
export { mapStopReason, streamResponse } from "./response.js";
export { convertTools } from "./tool-schema.js";
export { resolveCurrentSystemPrompt, resolveCurrentTools } from "./transcript.js";

export function streamAntigravity(
  model: Model<Api>,
  context: Context,
  options?: AntigravityStreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const opts = options ?? {};

  void runWithDiagnostics(() => runAntigravityStream({ stream, model, context, opts }));

  return stream;
}
