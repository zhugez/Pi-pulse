import type {
  ClaudeModelUsage,
  ClaudeUsage,
  ClaudeCompactBoundary,
} from "../types.js";

/**
 * Host opt-in for forwarding CLI-side tool results as `result` markers.
 * Read per call, not at module load, so a host (or a test) can flip it
 * without re-importing. Off by default: without it the wire format is
 * byte-identical to what shipped before 0.6.0, because a front-end that
 * has not learned the id-tagged shapes would render them as prose.
 */
export function resultForwardingEnabled(): boolean {
  return process.env.PI_CLAUDE_CLI_TOOL_RESULTS === "1";
}

/**
 * Flatten a tool_result's `content` to text. The CLI sends either a plain
 * string or an array of blocks; only text blocks contribute (a Read of an
 * image yields tool_reference/image blocks and an empty preview).
 */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        !!block &&
        typeof block === "object" &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

/**
 * Map Claude API stop reasons to pi's stop reason format.
 */

export function mapStopReason(
  reason: string | undefined,
): "stop" | "length" | "toolUse" {
  switch (reason) {
    case "tool_use":
      return "toolUse";
    case "max_tokens":
      return "length";
    case "end_turn":
    default:
      return "stop";
  }
}

/** Fold per-model spend into one `ClaudeUsage`; undefined when the CLI sent none. */
export function sumModelUsage(
  modelUsage: Record<string, ClaudeModelUsage> | undefined,
): Required<ClaudeUsage> | undefined {
  if (!modelUsage) return undefined;
  const entries = Object.values(modelUsage);
  if (entries.length === 0) return undefined;
  const total = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  };
  for (const entry of entries) {
    total.input_tokens += entry.inputTokens ?? 0;
    total.output_tokens += entry.outputTokens ?? 0;
    total.cache_read_input_tokens += entry.cacheReadInputTokens ?? 0;
    total.cache_creation_input_tokens += entry.cacheCreationInputTokens ?? 0;
  }
  return total;
}

/** Prompt size of one cycle: everything the model read, excluding output. */
export function contextOf(usage: ClaudeUsage): number {
  return (
    (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  );
}

/** The compact boundary's metadata, tolerating either key spelling. */
export function readCompactMetadata(envelope: ClaudeCompactBoundary): {
  trigger?: string;
  preTokens?: number;
  postTokens?: number;
  durationMs?: number;
} {
  const raw = (envelope.compact_metadata ??
    envelope.compactMetadata ??
    {}) as Record<string, unknown>;
  const num = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = raw[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return value;
      }
    }
    return undefined;
  };
  return {
    trigger: typeof raw.trigger === "string" ? raw.trigger : undefined,
    preTokens: num("pre_tokens", "preTokens"),
    postTokens: num("post_tokens", "postTokens"),
    durationMs: num("duration_ms", "durationMs"),
  };
}
