import {
  calculateCost,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { setLastStatus } from "../diagnostics/diagnostics.js";
import { StopReason } from "../types/enums.js";
import { PROVIDER_ID } from "../models/models.js";
import { ANTIGRAVITY_API, type ActiveBlock, type StreamChunk } from "../types/types.js";
import { friendlyAntigravityError } from "./errors.js";
import { sanitizeToolCallId } from "./tool-call-id.js";

/** Exported for unit tests. */
export function mapStopReason(reason: string | undefined): StopReason {
  if (reason === "STOP") return StopReason.Stop;
  if (reason === "MAX_TOKENS") return StopReason.Length;
  return reason ? StopReason.Error : StopReason.Stop;
}
export function asToolCallArguments(args: Record<string, unknown> | undefined): ToolCall["arguments"] {
  return (args ?? {}) as ToolCall["arguments"];
}
export function createOutput(model: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: ANTIGRAVITY_API,
    provider: PROVIDER_ID,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/** Exported for unit tests. */

export async function streamResponse(
  response: Response,
  stream: AssistantMessageEventStream,
  output: AssistantMessage,
  model?: Model<Api>,
): Promise<boolean> {
  if (!response.body) throw new Error("No response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Consumed-prefix offset: the buffer is compacted once per network chunk instead of
  // re-copying the whole remainder for every SSE line.
  let scanStart = 0;
  let started = false;
  let currentBlock: ActiveBlock | null = null;
  let hasContent = false;
  let sawFinishReason = false;
  let stray = "";
  const blocks = output.content;
  const blockIndex = () => blocks.length - 1;

  const consumeStray = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(":")) return;
    stray = stray ? `${stray}\n${trimmed}` : trimmed;
    const start = stray.indexOf("{");
    if (start < 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(stray.slice(start));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !("error" in parsed)) return;
    const record = parsed as { error?: { code?: unknown; message?: unknown } };
    const status = typeof record.error?.code === "number" ? record.error.code : undefined;
    if (status !== undefined) setLastStatus(status);
    const friendly = friendlyAntigravityError(status, stray.slice(start));
    throw new Error(status ? `${friendly} (${status})` : friendly);
  };

  const handleLine = (line: string) => {
    if (!line.startsWith("data:")) {
      consumeStray(line);
      return;
    }
    const json = line.slice(5).trim();
    if (!json || json === "[DONE]") return;

    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(json) as StreamChunk;
    } catch {
      return;
    }

    if (chunk.error) {
      const status = typeof chunk.error.code === "number" ? chunk.error.code : undefined;
      if (status !== undefined) setLastStatus(status);
      const friendly = friendlyAntigravityError(status, JSON.stringify({ error: chunk.error }));
      throw new Error(status ? `${friendly} (${status})` : chunk.error.message || friendly);
    }

    const responseData = chunk.response || chunk;
    const candidate = responseData.candidates?.[0];

    for (const part of candidate?.content?.parts || []) {
      if (part.text !== undefined) {
        hasContent = true;
        const isThinking = part.thought === true;
        const type = isThinking ? "thinking" : "text";
        if (!currentBlock || currentBlock.type !== type) {
          finishCurrent();
          currentBlock = isThinking
            ? { type: "thinking", thinking: "", thinkingSignature: undefined }
            : { type: "text", text: "" };
          blocks.push(currentBlock);
          ensureStarted();
          stream.push({
            type: isThinking ? "thinking_start" : "text_start",
            contentIndex: blockIndex(),
            partial: output,
          });
        }
        if (isThinking && currentBlock.type === "thinking") {
          currentBlock.thinking += part.text;
          if (part.thoughtSignature) currentBlock.thinkingSignature = part.thoughtSignature;
          stream.push({
            type: "thinking_delta",
            contentIndex: blockIndex(),
            delta: part.text,
            partial: output,
          });
        } else if (!isThinking && currentBlock.type === "text") {
          currentBlock.text += part.text;
          if (part.thoughtSignature) currentBlock.textSignature = part.thoughtSignature;
          stream.push({
            type: "text_delta",
            contentIndex: blockIndex(),
            delta: part.text,
            partial: output,
          });
        }
      }

      if (part.functionCall) {
        hasContent = true;
        finishCurrent();
        const rawId = part.functionCall.id || "";
        const toolCall: ToolCall = {
          type: "toolCall",
          id: sanitizeToolCallId(rawId, part.functionCall.name),
          name: part.functionCall.name || "",
          arguments: asToolCallArguments(part.functionCall.args),
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        };
        blocks.push(toolCall);
        ensureStarted();
        stream.push({ type: "toolcall_start", contentIndex: blockIndex(), partial: output });
        stream.push({
          type: "toolcall_delta",
          contentIndex: blockIndex(),
          delta: JSON.stringify(toolCall.arguments),
          partial: output,
        });
        stream.push({
          type: "toolcall_end",
          contentIndex: blockIndex(),
          toolCall,
          partial: output,
        });
      }
    }

    if (candidate?.finishReason) {
      sawFinishReason = true;
      output.rawStopReason = candidate.finishReason;
      output.stopReason = blocks.some((b) => b.type === "toolCall")
        ? StopReason.ToolUse
        : mapStopReason(candidate.finishReason);
    }

    if (responseData.usageMetadata) {
      const prompt = responseData.usageMetadata.promptTokenCount || 0;
      const cacheRead = responseData.usageMetadata.cachedContentTokenCount || 0;
      const thoughts = responseData.usageMetadata.thoughtsTokenCount || 0;
      output.usage.input = prompt - cacheRead;
      output.usage.output = (responseData.usageMetadata.candidatesTokenCount || 0) + thoughts;
      output.usage.reasoning = thoughts;
      output.usage.cacheRead = cacheRead;
      output.usage.totalTokens = responseData.usageMetadata.totalTokenCount || 0;
      if (model?.cost) {
        calculateCost(model, output.usage);
      } else {
        output.usage.cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
      }
    }
  };

  const ensureStarted = () => {
    if (!started) {
      stream.push({ type: "start", partial: output });
      started = true;
    }
  };

  const finishCurrent = () => {
    if (!currentBlock) return;
    if (currentBlock.type === "text") {
      stream.push({
        type: "text_end",
        contentIndex: blockIndex(),
        content: currentBlock.text,
        partial: output,
      });
    } else {
      stream.push({
        type: "thinking_end",
        contentIndex: blockIndex(),
        content: currentBlock.thinking,
        partial: output,
      });
    }
    currentBlock = null;
  };

  while (true) {
    const result = await reader.read();
    if (result.done) break;
    if (!(result.value instanceof Uint8Array)) continue;
    buffer += decoder.decode(result.value, { stream: true });

    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf("\n", scanStart)) !== -1) {
      const line = buffer.slice(scanStart, newlineIdx);
      scanStart = newlineIdx + 1;
      handleLine(line.replace(/\r$/, ""));
    }

    if (scanStart > 0) {
      buffer = buffer.slice(scanStart);
      scanStart = 0;
    }
  }

  buffer += decoder.decode();
  if (buffer.length > 0) handleLine(buffer.replace(/\r$/, ""));
  if (!sawFinishReason) {
    throw new Error(
      "Antigravity stream ended without a finish reason; the response was terminated before completion.",
    );
  }

  finishCurrent();
  return hasContent;
}
