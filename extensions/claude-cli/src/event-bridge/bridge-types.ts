import type {
  ClaudeApiEvent,
  ClaudeAssistantEnvelope,
  ClaudeResultMessage,
  ClaudeUserEnvelope,
  ClaudeCompactBoundary,
  TrackedContentBlock,
} from "../types.js";
import type { AssistantMessage } from "@earendil-works/pi-ai";

/**
 * Extended tracking for tool_use content blocks during streaming.
 * Stores the Claude tool name for argument translation at block_stop.
 */
export interface TrackedToolBlock {
  type: "tool_use";
  index: number;
  cycle: number;
  /** Position in output.content, or -1 when not materialized. */
  contentIndex: number;
  id: string;
  name: string; // Already mapped to pi name
  claudeName: string; // Original Claude name for arg translation
  arguments: Record<string, unknown>;
  partialJson: string;
}

/** Union of tracked block types for the blocks array. */
export type TrackedBlock = TrackedContentBlock | TrackedToolBlock;

/**
 * The event bridge interface returned by createEventBridge.
 * handleEvent processes each Claude API streaming event and pushes
 * the appropriate pi events to the stream.
 * getOutput returns the accumulated AssistantMessage.
 */
export interface EventBridge {
  handleEvent(event: ClaudeApiEvent): void;
  /**
   * Complete-message envelopes (one per finished content block). Used for
   * CLI-side tool visibility: tools pi cannot execute (WebSearch, user MCP
   * servers, ToolSearch, …) run inside the CLI between cycles and would
   * otherwise be invisible — each becomes a one-line marker text block.
   */
  handleAssistantEnvelope(envelope: ClaudeAssistantEnvelope): void;
  /**
   * The `user` envelopes the CLI feeds back between cycles, carrying a
   * `tool_result` for each CLI-side tool it executed. Dropped unless the
   * host opts in with PI_CLAUDE_CLI_TOOL_RESULTS=1, in which case each
   * result becomes a `result` marker paired to its call marker by
   * tool_use_id — the missing half that lets a front-end render CLI-side
   * tools as expandable rows instead of fire-and-forget lines.
   */
  handleUserEnvelope(envelope: ClaudeUserEnvelope): void;
  /**
   * The CLI compacted its own session mid-episode. Resets the reported
   * context to the compacted size and appends a `[Claude Code · compact {…}]`
   * marker so a front-end can draw its compaction divider where the cut
   * actually happened.
   */
  handleCompactBoundary(envelope: ClaudeCompactBoundary): void;
  /**
   * Append a pre-built marker text block. Used for sub-agent lifecycle, whose
   * events arrive as top-level `system` envelopes rather than content blocks
   * (`src/task-tracker.ts`). The bridge stays the only writer of
   * `output.content`.
   */
  appendMarker(text: string): void;
  /**
   * The final `result` envelope: authoritative cumulative usage for the
   * whole episode, plus a safety net that appends the final answer text if
   * any stream pathology kept it out of the bridged content.
   */
  applyResult(result: ClaudeResultMessage): void;
  getOutput(): AssistantMessage;
}
