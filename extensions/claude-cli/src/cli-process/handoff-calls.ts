import {
  errorResult,
  type HandoffCall,
  type HandoffResult,
} from "../handoff-broker.js";

/** Refusal for a `tools/call` that names no live tool_use block of ours. */
export const UNMATCHED_CALL_MESSAGE =
  "pi could not match this tool call to an assistant tool_use block";

/**
 * Handoff bookkeeping of one CliProcess: matches the CLI's proxied
 * `tools/call` requests to the tool_use blocks it streamed and to pi's
 * results, whichever side arrives first.
 */
export class HandoffCalls {
  /** Handoff tool_use ids seen in the current assistant message. */
  private awaiting = new Set<string>();
  /** pi tool name the model asked for, by tool_use id. */
  private awaitedNames = new Map<string, string>();
  /** `tools/call` arrived, pi has not answered yet. */
  private pending = new Map<string, HandoffCall>();
  /** pi answered, `tools/call` has not arrived yet. */
  private ready = new Map<string, HandoffResult>();

  /** A handoff tool_use block streamed in the current assistant message. */
  note(toolUseId: string, piToolName?: string): void {
    this.awaiting.add(toolUseId);
    if (piToolName) this.awaitedNames.set(toolUseId, piToolName);
  }

  covers(toolUseIds: string[]): boolean {
    return toolUseIds.every(
      (id) => this.awaiting.has(id) || this.pending.has(id),
    );
  }

  /** Deliver pi's result. Answers the CLI now or when its call arrives. */
  deliver(toolUseId: string, result: HandoffResult): void {
    const call = this.pending.get(toolUseId);
    if (call) {
      this.pending.delete(toolUseId);
      call.respond(result);
      return;
    }
    this.awaiting.delete(toolUseId);
    this.ready.set(toolUseId, result);
  }

  /** The schema server forwarded a `tools/call`. */
  onCall(call: HandoffCall): void {
    const id = call.toolUseId;
    if (!id) {
      // No id tag (older CLI). Fall back to the single awaited handoff if the
      // shape is unambiguous, otherwise refuse rather than guess.
      const ids = [...this.awaiting, ...this.ready.keys()];
      if (ids.length !== 1) {
        call.respond(errorResult(UNMATCHED_CALL_MESSAGE));
        return;
      }
      this.routeCall(ids[0], call);
      return;
    }
    // An id must name a tool_use block this process actually streamed and has
    // not answered yet. Anything else — an id from a sub-agent's nested block,
    // a replayed id, a value invented by whoever reached the socket — is
    // refused. It used to land in `pending`, where nothing would ever deliver
    // a result for it and the caller blocked until the MCP timeout (an hour).
    if (!this.awaiting.has(id) && !this.ready.has(id)) {
      call.respond(errorResult(UNMATCHED_CALL_MESSAGE));
      return;
    }
    const expected = this.awaitedNames.get(id);
    if (expected && call.name && call.name !== expected) {
      call.respond(
        errorResult(
          `pi refused this tool call: tool_use ${id} asked for "${expected}", not "${call.name}"`,
        ),
      );
      return;
    }
    this.routeCall(id, call);
  }

  private routeCall(id: string, call: HandoffCall): void {
    this.awaiting.delete(id);
    this.awaitedNames.delete(id);
    const ready = this.ready.get(id);
    if (ready) {
      this.ready.delete(id);
      call.respond(ready);
      return;
    }
    this.pending.set(id, call);
  }

  /** Answer every open call with an error; used on retire and turn end. */
  failAll(message: string): void {
    for (const call of this.pending.values())
      call.respond(errorResult(message));
    this.pending.clear();
    this.awaiting.clear();
    this.awaitedNames.clear();
    this.ready.clear();
  }
}
