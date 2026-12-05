import type { ClaudeAssistantEnvelope, ClaudeUserEnvelope } from "../types.js";
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  TextContent,
} from "@earendil-works/pi-ai";
import { isHandoffClaudeTool } from "../tool-mapping.js";
import { buildCallPayload, buildResultPayload } from "../tool-markers.js";
import type { TrackedBlock } from "./bridge-types.js";
import { resultForwardingEnabled, resultText } from "./stream-helpers.js";

export type TextBlockContext = {
  blocks: TrackedBlock[];
  output: AssistantMessage;
  started: { value: boolean };
  stream: AssistantMessageEventStream;
};

/** Append a synthetic text block (markers) to the message being built. */
export function appendTextBlockContext(
  { blocks, output, started, stream }: TextBlockContext,
  text: string,
): void {
  if (!started.value) {
    stream.push({ type: "start", partial: output });
    started.value = true;
  }
  const contentIndex = output.content.length;
  blocks.push({ type: "text", text, index: -1, cycle: -1, contentIndex });
  output.content.push({ type: "text" as const, text: "" });
  stream.push({ type: "text_start", contentIndex, partial: output });
  (output.content[contentIndex] as TextContent).text = text;
  stream.push({
    type: "text_delta",
    contentIndex,
    delta: text,
    partial: output,
  });
  stream.push({
    type: "text_end",
    contentIndex,
    content: text,
    partial: output,
  });
}

export type UserEnvelopeContext = {
  markedTools: Map<string, string>;
  forwardedResultIds: Set<string>;
  appendTextBlock: (text: string) => void;
};

/** A user envelope: pair tool results with their earlier call markers. */
export function applyUserEnvelope(
  { markedTools, forwardedResultIds, appendTextBlock }: UserEnvelopeContext,
  envelope: ClaudeUserEnvelope,
): void {
  if (!resultForwardingEnabled()) return;
  // Sub-agent envelopes are the CLI's internal business, same as in
  // handleAssistantEnvelope.
  if (envelope.parent_tool_use_id) return;
  const envelopeBlocks = envelope.message?.content ?? [];
  // `tool_use_result` sits on the ENVELOPE, not on the block, so it can
  // only be attributed when the envelope carries a single result. In every
  // capture so far the CLI sends one per envelope; a batched envelope from
  // some future version degrades to the text-only summary rather than
  // labelling one tool's outcome with another's metrics.
  const results = envelopeBlocks.filter((block: any) => block.type === "tool_result");
  const detail = results.length === 1 ? envelope.tool_use_result : undefined;

  for (const block of envelopeBlocks) {
    if (block.type !== "tool_result" || !block.tool_use_id) continue;
    // Only results for tools that got a call marker. Everything else is
    // either a handoff replay (pi executed it and has the real result —
    // rendering it again would double it) or noise from an envelope this
    // bridge never saw.
    const tool = markedTools.get(block.tool_use_id);
    if (!tool) continue;
    if (forwardedResultIds.has(block.tool_use_id)) continue;
    forwardedResultIds.add(block.tool_use_id);

    let payload: Record<string, unknown>;
    try {
      payload = buildResultPayload({
        tool,
        isError: block.is_error === true,
        text: resultText(block.content),
        detail,
      });
    } catch {
      // A marker must never cost a turn. Status alone still pairs.
      payload = { status: block.is_error ? "error" : "ok", tool };
    }
    appendTextBlock(
      `[Claude Code · result #${block.tool_use_id} ${JSON.stringify(payload)}]`,
    );
  }
}

export type AssistantEnvelopeContext = {
  markedTools: Map<string, string>;
  appendTextBlock: (text: string) => void;
};

/** An assistant envelope: emit a marker for each CLI-executed tool call. */
export function applyAssistantEnvelope(
  { markedTools, appendTextBlock }: AssistantEnvelopeContext,
  envelope: ClaudeAssistantEnvelope,
): void {
  // Sub-agent envelopes are the CLI's internal business.
  if (envelope.parent_tool_use_id) return;
  for (const block of envelope.message?.content ?? []) {
    if (block.type !== "tool_use" || !block.name || !block.id) continue;
    // Handoff tools already streamed through the SSE path as real pi
    // tool calls — markers are for everything the CLI executes itself,
    // which in observer mode includes the built-in file tools.
    if (isHandoffClaudeTool(block.name)) continue;
    if (markedTools.has(block.id)) continue;
    markedTools.set(block.id, block.name);

    let argsPayload = "";
    try {
      argsPayload = buildCallPayload(block.name, block.input);
    } catch {
      /* unserializable input — marker still names the tool */
    }
    // WIRE CONTRACT — front-ends parse these strings.
    //
    //   [Claude Code · <ToolName>]              (no arguments)
    //   [Claude Code · <ToolName> <argsJson>]
    //
    // With PI_CLAUDE_CLI_TOOL_RESULTS=1 — a host opt-in, because a
    // front-end that has not learned these shapes renders them as prose —
    // the call marker gains an id tag and a result marker follows when the
    // CLI reports the tool's outcome (`handleUserEnvelope`):
    //
    //   [Claude Code · <ToolName> #<toolUseId> <argsJson>]
    //   [Claude Code · result #<toolUseId> <payloadJson>]
    //
    // BOTH payloads are complete, parseable JSON — since 0.8.0 for the
    // call payload, which used to be `JSON.stringify(input)` cut at 120
    // characters and so was usually invalid and usually missing the end of
    // the one value worth reading. `src/tool-markers.ts` explains what
    // that cost and what it selects instead.
    //
    // Phosphor matches /^\[Claude Code · ([^\s\]]+)(?:\s+([\s\S]*))?\]$/ to
    // render these as activity rows instead of prose; anything it cannot
    // match falls back to being shown as raw markdown, which is what this
    // marker existed to avoid. Change the shapes only together with the
    // consumers.
    const idTag = resultForwardingEnabled() ? ` #${block.id}` : "";
    const args = argsPayload ? ` ${argsPayload}` : "";
    appendTextBlock(`[Claude Code · ${block.name}${idTag}${args}]`);
  }
}
