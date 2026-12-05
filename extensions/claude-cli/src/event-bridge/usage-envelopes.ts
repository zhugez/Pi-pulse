import type {
  ClaudeApiEvent,
  ClaudeResultMessage,
  ClaudeUsage,
  ClaudeCompactBoundary,
} from "../types.js";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import {
  mapStopReason,
  sumModelUsage,
  readCompactMetadata,
} from "./stream-helpers.js";

export type ApplyResultContext = {
  output: AssistantMessage;
  cumulativeUsage: Required<ClaudeUsage>;
  cycleUsage: { value: ClaudeUsage };
  recomputeUsage: () => void;
  appendTextBlock: (text: string) => void;
};

/** The result envelope closes the episode: final usage, cost and stop reason. */
export function applyResultEnvelope(
  { output, cumulativeUsage, cycleUsage, recomputeUsage, appendTextBlock }: ApplyResultContext,
  result: ClaudeResultMessage,
): void {
  // Authoritative spend for the whole episode. `modelUsage` is preferred
  // over `usage` because `usage` is the MAIN AGENT ONLY: sub-agents run
  // inside the CLI and never appear in the parent stream, so their tokens
  // — often the majority — were simply missing from what the host billed.
  // Same for helper models like the haiku auto-titler.
  //
  // Measured 2026-08-27: a lane's turn reported $2.34 while seven
  // sub-agents spent 28.6M cache-read tokens on top of it, a 10x
  // under-report. On a captured single-sub-agent episode `modelUsage`
  // summed to exactly main + sub-agent (102,641 cache-read / 56,920
  // cache-write), which is why it is trusted here.
  const totals = sumModelUsage(result.modelUsage) ?? result.usage;
  if (totals) {
    cumulativeUsage.input_tokens =
      totals.input_tokens ?? cumulativeUsage.input_tokens;
    cumulativeUsage.output_tokens =
      totals.output_tokens ?? cumulativeUsage.output_tokens;
    cumulativeUsage.cache_read_input_tokens =
      totals.cache_read_input_tokens ??
      cumulativeUsage.cache_read_input_tokens;
    cumulativeUsage.cache_creation_input_tokens =
      totals.cache_creation_input_tokens ??
      cumulativeUsage.cache_creation_input_tokens;
    cycleUsage.value = {};
    recomputeUsage();
  }

  // Safety net: whatever ended the SSE stream early, the result envelope
  // carries the episode's final answer — never let it be lost.
  const finalText = (result.result ?? "").trim();
  if (finalText) {
    const streamedText = output.content
      .filter((c): c is TextContent => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    const tail = finalText.slice(-Math.min(finalText.length, 60));
    if (!streamedText.includes(tail)) {
      appendTextBlock(finalText);
    }
  }
}

export type CompactBoundaryContext = {
  cumulativeUsage: Required<ClaudeUsage>;
  cycleUsage: { value: ClaudeUsage };
  lastCycle: { tokens: number };
  recomputeUsage: () => void;
  appendTextBlock: (text: string) => void;
};

/** The compact boundary: bank the finished cycle, then report the marker. */
export function applyCompactBoundary(
  { cumulativeUsage, cycleUsage, lastCycle, recomputeUsage, appendTextBlock }: CompactBoundaryContext,
  envelope: ClaudeCompactBoundary,
): void {
  const meta = readCompactMetadata(envelope);

  // The context the model holds NOW is the compacted one. The CLI's
  // summarization pass is an API call whose prompt is the entire
  // pre-compaction conversation, and it is the last `message_start` this
  // bridge sees before the CLI carries on — so left alone, the latch keeps
  // that prompt as "the last cycle". Captured 2026-09-16: pi was told
  // 316,760 for a session the CLI had just cut to 37,239, and compacted its
  // own record on the phantom two minutes later. Bank the finished cycle
  // first so recomputeUsage() cannot re-latch it.
  if (meta.postTokens !== undefined && meta.postTokens > 0) {
    cumulativeUsage.input_tokens += cycleUsage.value.input_tokens ?? 0;
    cumulativeUsage.output_tokens += cycleUsage.value.output_tokens ?? 0;
    cumulativeUsage.cache_read_input_tokens +=
      cycleUsage.value.cache_read_input_tokens ?? 0;
    cumulativeUsage.cache_creation_input_tokens +=
      cycleUsage.value.cache_creation_input_tokens ?? 0;
    cycleUsage.value = {};
    lastCycle.tokens = meta.postTokens;
    recomputeUsage();
  }

  // Same wire shape as every other marker (`[Claude Code · Name {json}]`),
  // no `#id` tag because nothing pairs with it. Only reported figures go
  // in: a host must not read an absent `postTokens` as zero.
  const payload: Record<string, unknown> = {};
  if (meta.trigger !== undefined) payload.trigger = meta.trigger;
  if (meta.preTokens !== undefined) payload.preTokens = meta.preTokens;
  if (meta.postTokens !== undefined) payload.postTokens = meta.postTokens;
  if (meta.durationMs !== undefined) payload.durationMs = meta.durationMs;
  appendTextBlock(`[Claude Code · compact ${JSON.stringify(payload)}]`);
}

export type MessageDeltaContext = {
  output: AssistantMessage;
  cycleUsage: { value: ClaudeUsage };
  recomputeUsage: () => void;
};

/** message_delta carries the cycle's final stop reason and usage. */
export function applyMessageDelta(
  { output, cycleUsage, recomputeUsage }: MessageDeltaContext,
  event: ClaudeApiEvent,
): void {
  if (event.delta?.stop_reason) {
    // The LAST cycle's stop reason is the episode's stop reason.
    output.stopReason = mapStopReason(event.delta.stop_reason);
  }

  const usage = event.usage;
  if (usage) {
    // message_delta carries the cycle's final numbers — overwrite within
    // the cycle, never across cycles (those are banked at message_start).
    if (usage.input_tokens != null)
      cycleUsage.value.input_tokens = usage.input_tokens;
    if (usage.output_tokens != null)
      cycleUsage.value.output_tokens = usage.output_tokens;
    if (usage.cache_read_input_tokens != null)
      cycleUsage.value.cache_read_input_tokens = usage.cache_read_input_tokens;
    if (usage.cache_creation_input_tokens != null)
      cycleUsage.value.cache_creation_input_tokens =
        usage.cache_creation_input_tokens;
    recomputeUsage();
  }
}
