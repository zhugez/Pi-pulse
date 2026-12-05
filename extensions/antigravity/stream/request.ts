import type { Api, Context, Model } from "@earendil-works/pi-ai";
import {
  AntigravityRequestType,
  AntigravityUserAgent,
  GeminiRole,
  GeminiToolCallingMode,
  ToolChoice,
} from "../types/enums.js";
import { getMaxOutputTokens, getThinkingConfig } from "../models/models.js";
import type {
  AntigravityGenerateRequest,
  AntigravityStreamOptions,
  GeminiGenerationConfig,
  GeminiRequestBody,
} from "../types/types.js";
import {
  antigravityRequestEnvelope,
  resolveSessionTrajectory,
  sanitizeText,
} from "../utils/util.js";
import { resolveCurrentSystemPrompt, resolveCurrentTools } from "./transcript.js";
import { convertTools } from "./tool-schema.js";
import { skillBlocks } from "./content-parts.js";
import { convertMessages } from "./convert-messages.js";

export const ANTIGRAVITY_SYSTEM_INSTRUCTION =
  "You are Antigravity, a powerful agentic AI coding assistant designed by Google DeepMind. " +
  "You are pair programming with a user to solve coding tasks. Be concise, practical, and tool-aware.";

export const ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION =
  'CRITICAL: NEVER output rule checks, formatting guidelines, constraint checklists (e.g. "No emdashes"), or your thinking/personality preambles in the final response. Output only the final response.';

export function mapToolChoiceMode(
  toolChoice: AntigravityStreamOptions["toolChoice"],
): GeminiToolCallingMode {
  if (toolChoice === ToolChoice.None) return GeminiToolCallingMode.None;
  if (toolChoice === ToolChoice.Any || toolChoice === ToolChoice.Required)
    return GeminiToolCallingMode.Any;
  return GeminiToolCallingMode.Auto;
}

/** Exported for unit tests. */
export function buildRequest(
  model: Model<Api>,
  context: Context,
  projectId: string,
  options: AntigravityStreamOptions,
  runtimeModel: string,
): AntigravityGenerateRequest {
  const injectedSkills = context.messages.flatMap((msg) =>
    msg.role === "user" ? skillBlocks(msg.content) : [],
  );
  const systemPromptText = resolveCurrentSystemPrompt(context);
  const declaredTools = resolveCurrentTools(context);
  const systemParts = systemPromptText
    ? [{ text: sanitizeText(systemPromptText) }]
    : [{ text: ANTIGRAVITY_SYSTEM_INSTRUCTION }, { text: ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION }];
  systemParts.push(...injectedSkills.map((skill) => ({ text: sanitizeText(skill) })));

  const contents = convertMessages(model, context, runtimeModel);
  const hasUserText = contents.some(
    (turn) =>
      turn.role === GeminiRole.User &&
      turn.parts.some((part) => "text" in part && Boolean(part.text.trim())),
  );
  if (!hasUserText && (injectedSkills.length > 0 || Boolean(systemPromptText))) {
    contents.unshift({
      role: GeminiRole.User,
      parts: [{ text: "Apply the active system instructions." }],
    });
  }

  const request: GeminiRequestBody = {
    contents,
    systemInstruction: {
      role: GeminiRole.User,
      parts: systemParts,
    },
  };

  const generationConfig: GeminiGenerationConfig = {};
  if (options.temperature !== undefined) generationConfig.temperature = options.temperature;
  const thinking = getThinkingConfig(runtimeModel, options.reasoning ?? "off");
  if (thinking) generationConfig.thinkingConfig = thinking;
  const maxAllowed = getMaxOutputTokens(model.id, runtimeModel);
  if (options.maxTokens !== undefined) {
    generationConfig.maxOutputTokens = Math.min(options.maxTokens, maxAllowed);
  } else {
    generationConfig.maxOutputTokens = Math.min(maxAllowed, model.maxTokens || maxAllowed);
  }
  if (Object.keys(generationConfig).length) request.generationConfig = generationConfig;

  const isClaude = model.id.startsWith("claude-") || runtimeModel.startsWith("claude-");
  const tools = convertTools(declaredTools, isClaude || model.id.startsWith("gpt-oss-"));
  if (tools) {
    request.tools = tools;
  }
  if (options.toolChoice && options.toolChoice !== ToolChoice.Auto) {
    request.toolConfig = {
      functionCallingConfig: {
        mode: mapToolChoiceMode(options.toolChoice),
      },
    };
  }

  const isNonGemini =
    isClaude ||
    model.id.startsWith("gpt-oss-") ||
    runtimeModel.startsWith("gpt-oss-") ||
    (!model.id.startsWith("gemini-") && !runtimeModel.startsWith("gemini-"));

  // Pure agy CLI wire alignment:
  // - step in requestId (.../<step>) equals contents.length (total content blocks)
  // - last_step_index is 0-based index of the last content block (contents.length - 1)
  // - request_id is ${trajectoryId}-${requestIndex} (0-based HTTP request sequence counter)
  //   In multi-turn agent loops (with tools), every completed assistant response increments the request counter.
  const step = Math.max(1, request.contents.length);
  const lastStepIndex = String(Math.max(0, request.contents.length - 1));
  const requestIndex =
    context.messages?.filter(
      (m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted",
    ).length ?? 0;

  const { conversationId, trajectoryId, sessionId } = resolveSessionTrajectory(
    context,
    options.sessionId,
  );

  const envelope = antigravityRequestEnvelope(runtimeModel, {
    isClaude,
    isNonGemini,
    step,
    lastStepIndex,
    requestIndex,
    conversationId,
    trajectoryId,
    sessionId,
  });
  request.sessionId = envelope.sessionId;
  request.labels = envelope.labels;

  return {
    project: projectId,
    model: runtimeModel,
    request,
    requestType: AntigravityRequestType.Agent,
    userAgent: AntigravityUserAgent.Antigravity,
    requestId: envelope.requestId,
  };
}

/** Debug aid for ANTIGRAVITY_DEBUG_DUMP=1: write the failed request to /tmp; dump failures are ignored. */
export async function dumpFailedRequest(
  build: () => AntigravityGenerateRequest,
  status: number | undefined,
  runtimeModel: string,
  lastText: string,
): Promise<void> {
  try {
    const body = JSON.stringify(build());
    let parsedBody: unknown = body;
    try {
      parsedBody = JSON.parse(body) as unknown;
    } catch {
      parsedBody = body;
    }
    await (
      await import("node:fs/promises")
    ).writeFile(
      "/tmp/antigravity-last-request.json",
      JSON.stringify(
        {
          status,
          runtimeModel,
          lastText: lastText.slice(0, 4000),
          body: parsedBody,
        },
        null,
        2,
      ),
    );
  } catch {
    // ignore dump failures
  }
}
