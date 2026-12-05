import type { ClaudeApiEvent, TrackedContentBlock } from "../types.js";
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import {
  mapClaudeToolNameToPi,
  translateClaudeArgsToPi,
  isHandoffClaudeTool,
} from "../tool-mapping.js";
import { isRecord } from "../../../shared/guards.js";
import type { TrackedToolBlock, TrackedBlock } from "./bridge-types.js";

export type DeltaContext = {
  output: AssistantMessage;
  stream: AssistantMessageEventStream;
  materializeThinking: (block: TrackedContentBlock) => void;
  trackedFor: (event: ClaudeApiEvent) => TrackedBlock | undefined;
};

/** One content_block_delta: text, thinking, tool-call JSON or a signature. */
export function applyContentBlockDelta(
  { output, stream, materializeThinking, trackedFor }: DeltaContext,
  event: ClaudeApiEvent,
): void {
  const deltaType = event.delta?.type;
  const block = trackedFor(event);
  if (!block) return;

  if (deltaType === "text_delta" && event.delta!.text != null) {
    if (block.type !== "text") return;
    block.text += event.delta!.text;
    (output.content[block.contentIndex] as TextContent).text = block.text;
    stream.push({
      type: "text_delta",
      contentIndex: block.contentIndex,
      delta: event.delta!.text,
      partial: output,
    });
  } else if (
    deltaType === "thinking_delta" &&
    event.delta!.thinking != null
  ) {
    if (block.type !== "thinking") return;
    // Empty thinking_delta events accompany encrypted thinking (verified
    // on sonnet-5): they carry no plaintext, so they must not bring a
    // thinking block into existence.
    if (block.contentIndex === -1) {
      if (event.delta!.thinking.length === 0) return;
      materializeThinking(block);
    }
    block.text += event.delta!.thinking;
    (output.content[block.contentIndex] as ThinkingContent).thinking =
      block.text;
    stream.push({
      type: "thinking_delta",
      contentIndex: block.contentIndex,
      delta: event.delta!.thinking,
      partial: output,
    });
  } else if (
    deltaType === "input_json_delta" &&
    event.delta!.partial_json != null
  ) {
    if (block.type !== "tool_use") return;
    block.partialJson += event.delta!.partial_json;
    try {
      const parsed = JSON.parse(block.partialJson);
      // Only an object may overwrite the arguments. A payload that parses
      // to null/array/scalar would otherwise land on the streaming partial
      // and be shown to the user as the tool's arguments.
      if (isRecord(parsed)) {
        block.arguments = parsed;
        (output.content[block.contentIndex] as any).arguments =
          block.arguments;
      }
    } catch {
      // Partial JSON not yet parseable -- keep previous arguments
    }
    stream.push({
      type: "toolcall_delta",
      contentIndex: block.contentIndex,
      delta: event.delta!.partial_json,
      partial: output,
    });
  } else if (
    deltaType === "signature_delta" &&
    event.delta!.signature != null
  ) {
    if (block.type !== "thinking") return;
    if (block.contentIndex === -1) {
      // Signature before (or without) any plaintext: hold it in case
      // plaintext follows. If it never does, the block is dropped.
      block.pendingSignature =
        (block.pendingSignature ?? "") + event.delta!.signature;
      return;
    }
    const contentBlock = output.content[
      block.contentIndex
    ] as ThinkingContent;
    contentBlock.thinkingSignature =
      (contentBlock.thinkingSignature || "") + event.delta!.signature;
  }
}

export type ApplyContentBlockStopContext = {
  blocks: TrackedBlock[];
  cycle: number;
  stream: AssistantMessageEventStream;
  output: AssistantMessage;
};

/** One content_block_stop: flush the tracked block as its *_end event. */
export function applyContentBlockStop({ blocks, cycle, stream, output }: ApplyContentBlockStopContext, event: ClaudeApiEvent): void {
  const idx = blocks.findIndex(
    (b) => b.cycle === cycle && b.index === event.index,
  );
  if (idx === -1) return;
  const block = blocks[idx];

  // Encrypted thinking: signature only, no plaintext. Drop it rather than
  // emit a content block with nothing to show.
  if (block.type === "thinking" && block.contentIndex === -1) {
    blocks.splice(idx, 1);
    return;
  }

  // Clean up the tracking index from the block (no longer needed)
  delete (block as any).index;

  if (block.type === "text") {
    stream.push({
      type: "text_end",
      contentIndex: block.contentIndex,
      content: block.text,
      partial: output,
    });
  } else if (block.type === "thinking") {
    stream.push({
      type: "thinking_end",
      contentIndex: block.contentIndex,
      content: block.text,
      partial: output,
    });
  } else if (block.type === "tool_use") {
    // Arguments stream in as input_json_delta events. A call with NO
    // arguments -- mcp({}), artifact_list() -- sends no deltas at all, so
    // the accumulator is still "" here. JSON.parse("") throws, and handing
    // pi the raw "" made it reject the call against the tool's schema with
    // `root: must be object`. Empty means {}, not malformed: that is the
    // difference between "the model sent no arguments" and "the arguments
    // did not arrive intact".
    //
    // Anything that is non-empty but unusable still passes through as its
    // raw string, on purpose. That text is the only evidence of what
    // actually arrived, and coercing it to {} would turn a visible failure
    // into a tool that silently ran with no arguments.
    let finalArgs: Record<string, unknown> | string;
    if (block.partialJson.trim() === "") {
      finalArgs = translateClaudeArgsToPi(block.claudeName, {});
    } else {
      try {
        const parsed = JSON.parse(block.partialJson);
        finalArgs = isRecord(parsed)
          ? translateClaudeArgsToPi(block.claudeName, parsed)
          : block.partialJson;
      } catch {
        finalArgs = block.partialJson;
      }
    }

    (output.content[block.contentIndex] as any).arguments = finalArgs;

    // ToolCall.arguments is typed as Record<string, any> in pi-ai, but we
    // intentionally emit a raw string when JSON parse fails completely.
    // Pi handles string arguments gracefully at runtime.
    const toolCall = {
      type: "toolCall" as const,
      id: block.id,
      name: block.name,
      arguments: finalArgs,
    } as ToolCall;

    stream.push({
      type: "toolcall_end",
      contentIndex: block.contentIndex,
      toolCall,
      partial: output,
    });
  }
}

export type StartContext = {
  blocks: TrackedBlock[];
  output: AssistantMessage;
  cycle: number;
  stream: AssistantMessageEventStream;
};

/** content_block_start: begin tracking the block and emit its *_start event. */
export function applyContentBlockStart({ blocks, output, cycle, stream }: StartContext, event: ClaudeApiEvent): void {
  const blockType = event.content_block?.type;

  if (blockType === "text") {
    const block: TrackedContentBlock = {
      type: "text",
      text: "",
      index: event.index ?? 0,
      cycle,
      contentIndex: output.content.length,
    };
    blocks.push(block);
    output.content.push({ type: "text" as const, text: "" });

    stream.push({
      type: "text_start",
      contentIndex: block.contentIndex,
      partial: output,
    });
  } else if (blockType === "thinking") {
    // Deliberately NOT materialized yet. Several Claude models (verified:
    // fable-5, opus-5, sonnet-5 at effort medium; haiku-4-5 is the
    // exception) stream ENCRYPTED thinking: a multi-kilobyte
    // signature_delta with no thinking_delta at all. Materializing on
    // start produced a thinking block with no text, which front-ends
    // faithfully rendered as an empty "thought". The block is created on
    // the first plaintext delta and dropped at block_stop if none arrives.
    const block: TrackedContentBlock = {
      type: "thinking",
      text: "",
      index: event.index ?? 0,
      cycle,
      contentIndex: -1,
    };
    blocks.push(block);
  } else if (blockType === "tool_use") {
    const claudeName = event.content_block!.name!;

    // Observer mode: the CLI executes its own tools (built-ins, WebSearch,
    // user MCP, Task). Those surface as marker text via the envelope path,
    // never as pi toolCall blocks. Only HANDOFF tools — custom pi tools
    // behind the schema-only MCP server — become toolCalls for pi's loop.
    if (!isHandoffClaudeTool(claudeName)) {
      return;
    }

    const piName = mapClaudeToolNameToPi(claudeName);
    const id = event.content_block!.id!;

    const block: TrackedToolBlock = {
      type: "tool_use",
      index: event.index ?? 0,
      cycle,
      contentIndex: output.content.length,
      id,
      name: piName,
      claudeName,
      arguments: {},
      partialJson: "",
    };
    blocks.push(block);
    output.content.push({
      type: "toolCall" as const,
      id,
      name: piName,
      arguments: {},
    } as ToolCall);

    stream.push({
      type: "toolcall_start",
      contentIndex: block.contentIndex,
      partial: output,
    });
  }
  // Unknown block types silently ignored
}
