import type {
  ClaudeApiEvent,
  ClaudeAssistantEnvelope,
  ClaudeResultMessage,
  ClaudeUsage,
  ClaudeUserEnvelope,
  ClaudeCompactBoundary,
  TrackedContentBlock,
} from "./types.js";
import { calculateCost } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { TrackedBlock, EventBridge } from "./event-bridge/bridge-types.js";
import { contextOf } from "./event-bridge/stream-helpers.js";
import {
  applyContentBlockDelta,
  applyContentBlockStop,
  applyContentBlockStart,
} from "./event-bridge/content-blocks.js";
import type { DeltaContext } from "./event-bridge/content-blocks.js";
import {
  applyResultEnvelope,
  applyCompactBoundary,
  applyMessageDelta,
} from "./event-bridge/usage-envelopes.js";
import {
  appendTextBlockContext,
  applyUserEnvelope,
  applyAssistantEnvelope,
} from "./event-bridge/markers.js";
export type { EventBridge };

/**
 * Create an event bridge that translates Claude API streaming events
 * into pi's AssistantMessageEventStream events.
 *
 * The bridge maintains internal state to track content blocks and
 * accumulate the final AssistantMessage. It handles:
 * - text content blocks (start/delta/stop -> text_start/text_delta/text_end)
 * - message lifecycle (message_start for usage, message_delta for stop reason, message_stop for done)
 * - unsupported block types (tool_use, thinking) with warnings
 */
export function createEventBridge(
  stream: AssistantMessageEventStream,
  model: Model<any>,
  options?: { markedTools?: Map<string, string> },
): EventBridge {
  // Tracked content blocks indexed by Claude's content_block index
  const blocks: TrackedBlock[] = [];

  // The accumulated output message
  const output: AssistantMessage = {
    role: "assistant" as const,
    content: [] as (TextContent | ThinkingContent | ToolCall)[],
    api: "claude-cli",
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };

  const started = { value: false };

  // One subprocess run is a full agentic EPISODE: N API calls ("cycles")
  // with CLI-side tool executions between them. SSE content_block indexes
  // reset every cycle, so blocks are matched per-cycle; usage is summed
  // across cycles (each message_delta carries that cycle's final numbers).
  let cycle = -1;
  const cumulativeUsage: Required<ClaudeUsage> = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  /** Boxed: handlers that reassign the whole cycle must share one binding. */
  const cycleUsage = { value: {} as ClaudeUsage };
  /**
   * Context size of the most recent cycle — what the model actually saw on
   * its last call, which is NOT the episode's summed usage.
   *
   * pi reads `usage.totalTokens` as the conversation's context size
   * (`calculateContextTokens` in pi's compaction module short-circuits on it)
   * and uses it for both the context gauge and the auto-compaction trigger.
   * Every cycle re-sends the same cached prefix, so summing cycles counts
   * that prefix once per cycle: a captured 3-cycle episode sums to 82,174
   * while the model's real context never exceeded 28,243. The host then
   * showed 41% of a 200k window instead of 14%, and a long enough turn
   * crossed pi's compaction threshold at a fraction of true occupancy.
   *
   * So the four component figures stay cumulative — they are what gets
   * billed — and `totalTokens` carries the last cycle's context instead.
   */
  const lastCycle = { tokens: 0 };
  /**
   * Tool ids already surfaced as markers (the envelope arrives once per
   * block), mapped to the tool each call named — the result marker reports
   * it, so a front-end can render a result row without pairing first.
   *
   * Shared across the episodes of one CLI process when the caller passes a
   * map: a built-in tool called in one episode may report its result in the
   * next (the process kept running through a proxied handoff).
   */
  const markedTools = options?.markedTools ?? new Map<string, string>();
  /** tool_use_ids whose result marker already went out (CLI dupe guard). */
  const forwardedResultIds = new Set<string>();

  /**
   * Fold per-model spend into one `ClaudeUsage`.
   *
   * Every entry counts, including models the session did not pick: a
   * sub-agent may run a different model, and the auto-titler always does.
   * Returns undefined when the CLI sent no `modelUsage` (older versions), so
   * the caller can fall back to the main-agent-only `usage`.
   *
   * The folded tokens are priced at the SESSION's model rates by
   * `calculateCost`. That is exact for sub-agents, which inherit the session
   * model, and slightly off for a cheaper helper model — a known skew worth
   * far less than the tokens it stops hiding.
   */
  /** Prompt size of one cycle: everything the model read, excluding output. */
  function recomputeUsage(): void {
    output.usage.input =
      cumulativeUsage.input_tokens + (cycleUsage.value.input_tokens ?? 0);
    output.usage.output =
      cumulativeUsage.output_tokens + (cycleUsage.value.output_tokens ?? 0);
    output.usage.cacheRead =
      cumulativeUsage.cache_read_input_tokens +
      (cycleUsage.value.cache_read_input_tokens ?? 0);
    output.usage.cacheWrite =
      cumulativeUsage.cache_creation_input_tokens +
      (cycleUsage.value.cache_creation_input_tokens ?? 0);
    // Latch the newest cycle we have numbers for. `applyResult` clears
    // cycleUsage, so a zero here means "no fresher figure", never "empty
    // context" — the last latched value must survive.
    const cycleContext = contextOf(cycleUsage.value);
    if (cycleContext > 0) lastCycle.tokens = cycleContext;
    output.usage.totalTokens =
      lastCycle.tokens > 0
        ? lastCycle.tokens
        : output.usage.input +
          output.usage.output +
          output.usage.cacheRead +
          output.usage.cacheWrite;
    calculateCost(model, output.usage);
  }

  /**
   * Append a complete text block through proper pi stream events. Tracked
   * blocks carry their own contentIndex, so appended blocks (markers, the
   * final-answer safety net) need no relationship to any SSE index.
   */
  const appendTextBlock = (text: string) =>
    appendTextBlockContext({ blocks, output, started, stream }, text);

  /** New cycle: bank the finished cycle's usage, then reset the per-cycle one. */
  function bankCycle(): void {
    cumulativeUsage.input_tokens += cycleUsage.value.input_tokens ?? 0;
    cumulativeUsage.output_tokens += cycleUsage.value.output_tokens ?? 0;
    cumulativeUsage.cache_read_input_tokens +=
      cycleUsage.value.cache_read_input_tokens ?? 0;
    cumulativeUsage.cache_creation_input_tokens +=
      cycleUsage.value.cache_creation_input_tokens ?? 0;
    cycleUsage.value = {};
    cycle++;
  }

  function handleEvent(event: ClaudeApiEvent): void {
    // Emit start event on first message — tells pi to begin incremental rendering
    if (!started.value) {
      stream.push({ type: "start", partial: output });
      started.value = true;
    }

    switch (event.type) {
      case "message_start":
        bankCycle();
        handleMessageStart(event);
        break;
      case "content_block_start":
        handleContentBlockStart(event);
        break;
      case "content_block_delta":
        handleContentBlockDelta(event);
        break;
      case "content_block_stop":
        handleContentBlockStop(event);
        break;
      case "message_delta":
        handleMessageDelta(event);
        break;
      case "message_stop":
        handleMessageStop();
        break;
      // Unknown event types are silently ignored
    }
  }

  function handleMessageStart(event: ClaudeApiEvent): void {
    const usage = event.message?.usage;
    if (usage) {
      cycleUsage.value = { ...usage };
      recomputeUsage();
    }
  }

  const handleContentBlockStart = (event: ClaudeApiEvent) =>
    applyContentBlockStart({ blocks, output, cycle, stream }, event);

  /** Locate the tracked block for this cycle's SSE index. */
  function trackedFor(event: ClaudeApiEvent): TrackedBlock | undefined {
    const idx = blocks.findIndex(
      (b) => b.cycle === cycle && b.index === event.index,
    );
    return idx === -1 ? undefined : blocks[idx];
  }

  /**
   * Create the pi content block for a thinking block that has now proven it
   * carries plaintext. Encrypted thinking never reaches this path, so it
   * never becomes an empty "thought" downstream.
   */
  function materializeThinking(block: TrackedContentBlock): void {
    block.contentIndex = output.content.length;
    output.content.push({
      type: "thinking" as const,
      thinking: "",
      thinkingSignature: block.pendingSignature ?? "",
    });
    block.pendingSignature = undefined;
    stream.push({
      type: "thinking_start",
      contentIndex: block.contentIndex,
      partial: output,
    });
  }

  const handleContentBlockDelta = (event: ClaudeApiEvent) => applyContentBlockDelta(deltaContext, event);

  const handleContentBlockStop = (event: ClaudeApiEvent) => applyContentBlockStop({ blocks, cycle, stream, output }, event);

  const handleMessageDelta = (event: ClaudeApiEvent) =>
    applyMessageDelta({ output, cycleUsage, recomputeUsage }, event);

  function handleMessageStop(): void {
    // No-op: done event is pushed by the provider after readline closes.
    // Pushing done here (synchronously) prevents pi from executing tools.
  }

  const handleAssistantEnvelope = (envelope: ClaudeAssistantEnvelope) =>
    applyAssistantEnvelope({ markedTools, appendTextBlock }, envelope);

  const handleUserEnvelope = (envelope: ClaudeUserEnvelope) =>
    applyUserEnvelope({ markedTools, forwardedResultIds, appendTextBlock }, envelope);

  /**
   * Normalize the CLI's compaction record from either spelling (see
   * `ClaudeCompactBoundary`). Only finite, non-negative numbers count as a
   * figure; anything else is "not reported" rather than a zero the host
   * would then believe.
   */
  const handleCompactBoundary = (envelope: ClaudeCompactBoundary) =>
    applyCompactBoundary(
      { cumulativeUsage, cycleUsage, lastCycle, recomputeUsage, appendTextBlock },
      envelope,
    );

  const applyResult = (result: ClaudeResultMessage) =>
    applyResultEnvelope({ output, cumulativeUsage, cycleUsage, recomputeUsage, appendTextBlock }, result);

  const deltaContext: DeltaContext = { output, stream, materializeThinking, trackedFor };

  return {
    handleEvent,
    handleAssistantEnvelope,
    handleUserEnvelope,
    handleCompactBoundary,
    appendMarker: appendTextBlock,
    applyResult,
    getOutput: () => output,
  };
}
