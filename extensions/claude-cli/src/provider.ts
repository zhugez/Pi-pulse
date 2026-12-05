/**
 * Provider orchestration — observer mode (docs/SPEC-observer-mode.md).
 *
 * The Claude CLI owns its loop, its tools, and its session. streamViaCli:
 * 1. Resolves the pi session's CLI session (session-map) — resume, or
 *    create/import a fresh one from pi's full history
 * 2. Reuses the session's live CLI process when one is parked (0.7.0), or
 *    spawns `claude -p` and writes the turn's prompt to stdin as NDJSON
 * 3. Streams events to pi: prose/thinking verbatim; the CLI's own tool
 *    executions as `[Claude Code · Name]` markers; HANDOFF tools (custom pi
 *    tools) as real pi toolCall blocks
 * 4. On a handoff tool at message_stop: ends pi's stream with
 *    stopReason=toolUse so pi executes the tool, while the CLI blocks on the
 *    proxied `tools/call`; the next pi call answers it on the SAME process
 *    (src/handoff-broker.ts, src/cli-process.ts). Without the proxy (no pi
 *    session id, or PI_CLAUDE_CLI_HANDOFF_PROXY=0) it falls back to a clean
 *    `interrupt` — never a kill, which corrupts the CLI transcript
 * 5. After `result`: parks the process for the next turn (idle timer) instead
 *    of killing it, so the CLI's system prompt — and its git snapshot — is
 *    built once per session, not once per call
 * 6. Hardened lifecycle: inactivity timeout, exit handler, streamEnded
 *    guard, abort = interrupt + delayed SIGKILL backstop, process registry
 */

import {
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Model,
} from "@earendil-works/pi-ai";
import { usesPiContext, ContextPolicyError } from "./context-policy.js";
import { createEventBridge } from "./event-bridge.js";
import { piContext as normalizePiContext } from "./pi-context.js";
import type {
  StreamViaCLiOptions,
  CliAttemptContext,
} from "./provider/attempt-options.js";
import { toHandoffResult } from "./provider/handoff-result.js";
import { runCliAttempt } from "./provider/cli-attempt.js";
export { toHandoffResult };

/**
 * Stream a response from Claude CLI as an AssistantMessageEventStream.
 *
 * Orchestrates the full subprocess lifecycle: resolve/resume the CLI session,
 * reuse or spawn the process, write the prompt or answer the pending handoff,
 * parse NDJSON, bridge events, handle result, park or clean up.
 *
 * @param model - The model to use (from pi's model catalog)
 * @param context - The conversation context with messages and system prompt
 * @param options - Optional cwd, abort signal, reasoning level, thinking budgets, and MCP plumbing
 * @returns An AssistantMessageEventStream that receives bridged events
 */
export function streamViaCli(
  model: Model<any>,
  context: { messages: any[]; systemPrompt?: string; tools?: any[] },
  options?: StreamViaCLiOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const piOwned = usesPiContext();
  // pi 0.86+ sends its prompt and tools as system messages and leaves
  // systemPrompt empty. Both policies read the current ones from there.
  context = normalizePiContext(context);
  function failPiRequest(error: string, reason: "error" | "aborted" = "error") {
    const message = createEventBridge(stream, model).getOutput();
    stream.push({
      type: "error",
      reason,
      error: { ...message, stopReason: reason, errorMessage: error },
    } as any);
    stream.end();
  }
  const attemptContext: CliAttemptContext = { stream, model, context, options, piOwned, failPiRequest };

  if (piOwned && options?.signal?.aborted) {
    failPiRequest("Request aborted", "aborted");
    return stream;
  }

  /**
   * One attempt. Returns "resume-miss" (without touching the stream) when the
   * sidecar pointed --resume at a CLI session that no longer exists on disk.
   * The driver below retries once with a fresh session imported from pi's
   * full history, re-recording the mapping.
   */

  (async () => {
    try {
      const outcome = await runCliAttempt(attemptContext, false);
      if (outcome === "resume-miss") {
        console.error(
          "[claude-cli] CLI session missing for --resume — importing pi history into a fresh CLI session",
        );
        await runCliAttempt(attemptContext, true);
      }
    } catch (err: any) {
      if (piOwned) {
        failPiRequest(err.message ?? "Unexpected error in streamViaCli");
        return;
      }
      if (err instanceof ContextPolicyError) {
        // pi's stream result must be an AssistantMessage, not a raw error
        // string (agent-loop inspects .content even when a call failed).
        const message = createEventBridge(stream, model).getOutput();
        stream.push({
          type: "done",
          reason: "stop",
          message: {
            ...message,
            content: [{ type: "text", text: err.message }],
            stopReason: "error",
            errorMessage: err.message,
          },
        } as any);
        stream.end();
        return;
      }
      stream.push({
        type: "error",
        reason: "error",
        error: err.message ?? "Unexpected error in streamViaCli",
      } as any);
      stream.end();
    } finally {
      // The sub-agent channel is state ABOUT a turn, so it must not outlive
      // one. Left standing, the last snapshot pins whatever the agents were
      // doing when the episode ended — a host then shows "running" for
      // agents that finished, or for agents that died, until the next turn
      // happens to publish something else.
      try {
        options?.onTaskProgress?.({ tasks: [], active: 0, completed: 0 });
      } catch {
        /* a status push must never break a turn */
      }
    }
  })();

  return stream;
}
