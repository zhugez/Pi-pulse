import type { EventBridge } from "../event-bridge.js";
import { isTaskSubtype, type TaskTracker } from "../task-tracker.js";
import type { NdjsonMessage } from "../types.js";
import type { StreamViaCLiOptions } from "./attempt-options.js";
import { sumModelUsage } from "../event-bridge/stream-helpers.js";
import { subUsage, type Usage4 } from "../cli-process.js";
import { usage4 } from "./usage.js";

/**
 * Forward an envelope that is neither a `stream_event` nor a `result` to the
 * bridge and the host callbacks. `selfInterrupted` freezes turn content.
 */
export function forwardSideEnvelope(
  msg: NdjsonMessage,
  bridge: EventBridge,
  taskTracker: TaskTracker,
  options: StreamViaCLiOptions | undefined,
  selfInterrupted: boolean,
): void {
  if (msg.type === "rate_limit_event") {
    // Account-level state, not turn content: hand it to the host so a
    // front-end can surface the window and its reset. Never touches
    // the assistant message.
    const info = (msg as any).rate_limit_info;
    if (info && typeof info === "object") {
      try {
        options?.onRateLimit?.(info);
      } catch {
        /* a status push must never break a turn */
      }
    }
  } else if (
    msg.type === "system" &&
    (msg as any).subtype === "compact_boundary"
  ) {
    // The CLI compacted its own session and will carry on by itself.
    // The host needs two things from it: the context is now the
    // compacted size (the bridge resets its latch — otherwise pi is
    // told the pre-compaction figure and compacts its own record on
    // it), and the transcript should show where the cut happened.
    if (!selfInterrupted) bridge.handleCompactBoundary(msg as any);
  } else if (msg.type === "system" && isTaskSubtype((msg as any).subtype)) {
    // Sub-agent lifecycle. The agents' own envelopes carry
    // parent_tool_use_id and stay internal to the CLI, but these arrive
    // at top level even for deeply nested agents — the one channel that
    // makes a fan-out visible at all (#23).
    if (!selfInterrupted) {
      const marker = taskTracker.apply(msg as any);
      if (marker) bridge.appendMarker(marker);
      try {
        options?.onTaskProgress?.(taskTracker.snapshot());
      } catch {
        /* a status push must never break a turn */
      }
    }
  } else if (msg.type === "assistant") {
    // Complete-block envelopes: marker text for the CLI's own tool
    // executions (built-ins, WebSearch, user MCP, …), which in observer
    // mode is every tool except handoffs.
    if (!selfInterrupted) bridge.handleAssistantEnvelope(msg as any);
  } else if (msg.type === "user") {
    // Tool results the CLI feeds back between cycles. Internal by
    // default; with PI_CLAUDE_CLI_TOOL_RESULTS=1 the bridge forwards
    // each one as a `result` marker paired to its call marker. Frozen
    // after an interrupt like every other content path.
    if (!selfInterrupted) bridge.handleUserEnvelope(msg as any);
  } else if (msg.type === "control_request") {
    // Answered by CliProcess (it must be, attached or not).
  }
}

/**
 * A `result`'s spend for this turn: the delta of the process-cumulative
 * `modelUsage` when present, else the per-turn `usage`. `processTotals` is
 * the new cumulative figure to remember, when the result carried one.
 */
export function resultTurnDelta(
  r: any,
  lastProcessTotals: Usage4,
): { turnDelta: Usage4; processTotals?: Usage4 } {
  const processTotals = sumModelUsage(r.modelUsage);
  if (processTotals) {
    return {
      turnDelta: subUsage(processTotals, lastProcessTotals),
      processTotals,
    };
  }
  // `usage` is per turn already (main agent only).
  return { turnDelta: usage4(r.usage) };
}
