import type {
  AssistantMessage,
  AssistantMessageEvent,
} from "@earendil-works/pi-ai";

/**
 * The event that ends a failed episode's stream: an "error" under pi
 * context, otherwise a well-formed "done" (`endStreamWithError` in
 * cli-attempt.ts explains why).
 */
export function episodeErrorEvent(
  output: AssistantMessage,
  errMsg: string,
  piOwned: boolean,
  aborted: boolean,
): AssistantMessageEvent {
  const errorMessage = {
    ...output,
    content: output.content?.length
      ? output.content
      : [{ type: "text" as const, text: `Error: ${errMsg}` }],
    stopReason: "stop" as const,
  };
  return piOwned
    ? ({
        type: "error",
        reason: aborted ? "aborted" : "error",
        error: {
          ...errorMessage,
          stopReason: aborted ? "aborted" : "error",
          errorMessage: errMsg,
        },
      } as any)
    : ({
        type: "done",
        reason: "stop",
        message: errorMessage,
      } as any);
}

/** The event that ends a successful episode's stream. */
export function episodeDoneEvent(
  output: AssistantMessage,
): AssistantMessageEvent {
  // If stopReason is toolUse but there are no pi-known tool calls in content,
  // it means only user MCP tools were called (filtered by event bridge).
  // Override to "stop" so pi doesn't try to execute non-existent tools.
  const piToolCalls = (output.content || []).filter(
    (c: any) => c.type === "toolCall",
  );
  const effectiveReason =
    output.stopReason === "toolUse" && piToolCalls.length === 0
      ? "stop"
      : output.stopReason;
  return {
    type: "done",
    reason:
      effectiveReason === "toolUse"
        ? "toolUse"
        : effectiveReason === "length"
          ? "length"
          : "stop",
    message: { ...output, stopReason: effectiveReason },
  };
}

/**
 * Nothing to hand pi: no content blocks and no tokens spent. Both halves
 * matter — a model that legitimately answers with silence still bills
 * for the call, so usage alone separates "said nothing" from "never
 * ran".
 */
export function outputIsEmpty(output: AssistantMessage): boolean {
  if (output.content.length > 0) return false;
  const u = output.usage;
  if (!u) return true;
  return (
    (u.input ?? 0) === 0 &&
    (u.output ?? 0) === 0 &&
    (u.cacheRead ?? 0) === 0 &&
    (u.cacheWrite ?? 0) === 0
  );
}

/** A `result` envelope that reports a failed turn. */
export function isErrorResult(r: any): boolean {
  return (
    r.subtype !== "success" ||
    r.is_error === true ||
    typeof r.error === "string" ||
    (Array.isArray(r.errors) && r.errors.length > 0)
  );
}

/** The most specific error text a failed `result` carries. */
export function resultErrorMessage(r: any): string {
  return (
    r.error ??
    (typeof r.result === "string" && r.is_error ? r.result : undefined) ??
    (Array.isArray(r.errors) && r.errors.length > 0
      ? r.errors.join("; ")
      : `Claude CLI returned ${r.subtype ?? "non-success result"}`)
  );
}
