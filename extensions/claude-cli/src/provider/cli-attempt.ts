import { buildResumePrompt } from "../prompt-builder.js";
import {
  forceKillProcess,
  cleanupSystemPromptFile,
  sendInterrupt,
} from "../process-manager.js";
import { createEventBridge } from "../event-bridge.js";
import { isTaskSubtype } from "../task-tracker.js";
import { isHandoffClaudeTool, mapClaudeToolNameToPi } from "../tool-mapping.js";
import { clearCliSession, clearSystemPrompt } from "../session-map.js";
import { removeSessionMcpConfig } from "../mcp-config.js";
import {
  parkCliProcess,
  addUsage,
  subUsage,
  maxUsage,
  ZERO_USAGE,
  type Usage4,
  type EpisodeSink,
} from "../cli-process.js";
import { historyHash, replayPiMessages } from "../pi-context.js";
import {
  INACTIVITY_TIMEOUT_MS,
  WAIT_FOR_AGENTS,
  AGENT_WAIT_TIMEOUT_MS,
  MAX_AGENT_CONTINUATIONS,
  MAX_EMPTY_CONTINUATIONS,
  keepaliveMs,
  HANDOFF_WAIT_MS,
} from "./episode-limits.js";
import type { CliAttemptContext } from "./attempt-options.js";
import { toHandoffResult } from "./handoff-result.js";
import { sumModelUsage } from "../event-bridge/stream-helpers.js";
import { usage4, bridgeUsage4 } from "./usage.js";
import {
  episodeDoneEvent,
  episodeErrorEvent,
  isErrorResult,
  outputIsEmpty,
  resultErrorMessage,
} from "./episode-events.js";
import { acquireCliProcess } from "./acquire-process.js";

/**
 * One attempt at the CLI episode. Destructured to the names the body already
 * used, so the extraction changed scope only, not behaviour.
 */
export async function runCliAttempt(
  { stream, model, context, options, piOwned, failPiRequest }: CliAttemptContext,
  forceFullReplay: boolean,
): Promise<"ok" | "resume-miss"> {
  let abortHandler: (() => void) | undefined;
  let resumeMiss = false;
  // Track HANDOFF tool_use blocks (custom pi tools) for the decision at
  // message_stop. Built-ins run natively and never end the episode.
  let sawHandoffTool = false;
  // Set once we have asked the CLI to end the turn (legacy handoff or
  // abort): stream content is frozen and only the result envelope is awaited.
  let selfInterrupted = false;
  // Set on pi-initiated abort so the turn ends quietly, not as an error.
  let aborted = false;
  // CLI session this attempt staged its system prompt under, so the finally
  // below can remove the right file. Only set when this attempt spawned.
  const staged: { promptFileKey?: string } = {};
  // The pi session, for parking.
  const piSessionId = options?.sessionId;

  try {
    const { live, mode, messages, delta, resumeSessionId } =
      await acquireCliProcess(
        { model, context, options, piOwned },
        forceFullReplay,
        staged,
      );
    const proc = live.proc;

    // ---- 3. The episode: one pi call's view of the process
    const bridge = createEventBridge(stream, model, {
      markedTools: live.markedTools,
    });
    const taskTracker = live.taskTracker;
    // Usage earlier episodes of this CLI turn already handed to pi. The
    // result's cumulative figures are reduced by this so the turn is billed
    // once across its episodes.
    const turnReportedBefore = live.turnReported;
    // Result deltas seen by THIS episode (a sub-agent wait yields several).
    let episodeResultTotals = ZERO_USAGE;

    // Guard against double stream.end() and double error events.
    let streamEnded = false;
    let finished = false;
    let resolveFinished!: () => void;
    const finishedPromise = new Promise<void>((r) => (resolveFinished = r));

    /** Detach from the process and let the driver push done. */
    function finishEpisode() {
      if (finished) return;
      finished = true;
      clearTimeout(inactivityTimer);
      clearTimeout(agentWaitTimer);
      live.detach();
      resolveFinished();
    }

    /**
     * End the stream with an error, using a "done" event instead of "error".
     *
     * Why "done" not "error": AssistantMessageEventStream.extractResult()
     * returns event.error (a string) for error events, but agent-loop.js
     * then calls message.content.filter() on the result, crashing because
     * a string has no .content property. By pushing "done" with a valid
     * AssistantMessage (content:[]), pi gets a well-formed object.
     */
    function endStreamWithError(errMsg: string) {
      if (streamEnded || resumeMiss) return;
      streamEnded = true;
      stream.push(
        episodeErrorEvent(bridge.getOutput(), errMsg, piOwned, aborted),
      );
      stream.end();
      // An episode that failed cannot vouch for the process it was
      // attached to; end it rather than park it for the next call.
      void live.retire();
      finishEpisode();
    }

    /** The process is not coming back: drop it from every registry. */
    async function discardProcess() {
      if (piSessionId) {
        // Nothing to do — the pool never held it while attached.
      }
      await live.retire();
      removeSessionMcpConfig(live.cliSessionId);
    }

    /** Keep the process for the session's next call, or end it. */
    function releaseProcess(reason: "turn-end" | "handoff") {
      if (!live.alive || live.retired) return;
      if (!piSessionId) {
        void live.retire();
        return;
      }
      if (reason === "handoff") {
        parkCliProcess(piSessionId, live, HANDOFF_WAIT_MS);
        return;
      }
      const idle = keepaliveMs();
      if (idle > 0) parkCliProcess(piSessionId, live, idle);
      else void live.retire();
    }

    // Inactivity timeout: kill subprocess if no stdout for INACTIVITY_TIMEOUT_MS
    let inactivityTimer: ReturnType<typeof setTimeout> | undefined;

    // Sub-agent wait state (see WAIT_FOR_AGENTS): how many `result`
    // envelopes have been treated as cycle boundaries, and the wall-clock
    // backstop that stops waiting no matter what the agents are doing.
    let agentContinuations = 0;
    // Results consumed by a prompt of the CLI's own. See
    // MAX_EMPTY_CONTINUATIONS.
    let emptyContinuations = 0;
    let agentWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let agentWaitExpired = false;
    let waitingForAgents = false;

    /**
     * End the episode on what it already has, without pushing an error.
     *
     * Only correct once a `result` has been seen. Before that, silence means
     * a wedged CLI and the turn has nothing — which is what the inactivity
     * timeout's error is for.
     */
    function endTurnOnPartialWork() {
      agentWaitExpired = true;
      // Agents may still be running inside the process; a fresh process
      // for the next turn is the safe outcome.
      void discardProcess();
      finishEpisode();
    }

    function resetInactivityTimer() {
      if (inactivityTimer !== undefined) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        // Waiting on sub-agents is the one state where silence is not a
        // failed turn: the model already spoke and the result already
        // landed. An agent that dies without notifying must not convert
        // that into an error and throw the content away.
        if (waitingForAgents) {
          endTurnOnPartialWork();
          return;
        }
        forceKillProcess(proc);
        endStreamWithError(
          `Claude CLI subprocess timed out: no output for ${INACTIVITY_TIMEOUT_MS / 1000} seconds`,
        );
      }, INACTIVITY_TIMEOUT_MS);
    }

    // Abort = the CLI's own interrupt (keeps the session resumable), with a
    // SIGKILL backstop in case the CLI is wedged and never emits a result.
    if (options?.signal) {
      abortHandler = () => {
        aborted = true;
        selfInterrupted = true;
        if (piOwned) {
          endStreamWithError("Request aborted");
          return;
        }
        sendInterrupt(proc);
        const backstop = setTimeout(() => forceKillProcess(proc), 2000);
        proc.once("close", () => clearTimeout(backstop));
      };

      if (options.signal.aborted) {
        abortHandler();
        return "ok";
      }
      options.signal.addEventListener("abort", abortHandler, { once: true });
    }

    /** Bill this episode from a `result`, net of what the turn already reported. */
    function applyResultUsage(r: any) {
      const processTotals = sumModelUsage(r.modelUsage);
      let turnDelta: Usage4;
      if (processTotals) {
        turnDelta = subUsage(processTotals, live.lastProcessTotals);
        live.lastProcessTotals = processTotals;
      } else {
        // `usage` is per turn already (main agent only).
        turnDelta = usage4(r.usage);
      }
      episodeResultTotals = addUsage(episodeResultTotals, turnDelta);
      const own = bridgeUsage4(bridge.getOutput());
      const billed = maxUsage(
        subUsage(episodeResultTotals, turnReportedBefore),
        own,
      );
      bridge.applyResult({
        ...r,
        modelUsage: undefined,
        usage: billed,
      });
    }

    const sink: EpisodeSink = {
      onError(err) {
        if (resumeMiss || finished) return;
        const stderr = live.getStderr();
        endStreamWithError(stderr || err.message);
      },
      onClose(code) {
        if (resumeMiss || finished) return;
        if (piOwned || (code !== 0 && code !== null)) {
          const stderr = live.getStderr();
          const message = stderr
            ? `Claude CLI exited with code ${code}: ${stderr.trim()}`
            : `Claude CLI exited unexpectedly with code ${code}`;
          endStreamWithError(message);
          return;
        }
        // stdout closed without a result: end on whatever was streamed.
        // The process is gone or going; it cannot serve another call.
        void live.retire();
        finishEpisode();
      },
      onMessage(msg) {
        if (resumeMiss || finished) return;
        // Reset inactivity timer on each line of output
        resetInactivityTimer();

        if (msg.type === "stream_event") {
          // Only forward top-level events to pi's event bridge.
          // Sub-agent events (parent_tool_use_id !== null) are internal to the CLI.
          const isTopLevel = !(msg as any).parent_tool_use_id;
          if (isTopLevel && !selfInterrupted) {
            bridge.handleEvent(msg.event);
          }

          // Track handoff tool_use blocks (top-level only). Built-ins and
          // CLI-internal tools execute natively and must not end the episode.
          if (
            isTopLevel &&
            msg.event.type === "content_block_start" &&
            msg.event.content_block?.type === "tool_use"
          ) {
            const toolName = msg.event.content_block.name;
            if (toolName && isHandoffClaudeTool(toolName)) {
              sawHandoffTool = true;
              const id = msg.event.content_block.id;
              // The broker sees the MCP-side (unprefixed) name, so record
              // the same form the schema server will send back.
              if (id)
                live.noteHandoffToolUse(id, mapClaudeToolNameToPi(toolName));
            }
          }

          if (
            isTopLevel &&
            msg.event.type === "message_stop" &&
            sawHandoffTool &&
            !selfInterrupted
          ) {
            if (live.allowHandoff) {
              // Proxied handoff: pi executes the tool while the CLI blocks
              // on `tools/call`. Hand the turn to pi now; the next call
              // answers the CLI on this same process. Nothing is written
              // to the CLI, so its transcript and cached prefix stay intact.
              live.turnReported = addUsage(
                turnReportedBefore,
                bridgeUsage4(bridge.getOutput()),
              );
              releaseProcess("handoff");
              finishEpisode();
              return;
            }
            // Legacy handoff: ask the CLI to end the turn CLEANLY so the
            // session file stays truthful and resumable, then wait for the
            // result envelope. Never SIGKILL here — a kill truncates the
            // transcript before the assistant turn is written, and every
            // later --resume then splices in synthetic "No response
            // requested." filler that the model eventually imitates.
            selfInterrupted = true;
            sendInterrupt(proc);
            return;
          }
        } else if (msg.type === "rate_limit_event") {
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
        } else if (
          msg.type === "system" &&
          isTaskSubtype((msg as any).subtype)
        ) {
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
        } else if (msg.type === "result") {
          const r: any = msg as any;
          const isError = isErrorResult(r);
          if (isError && !selfInterrupted && !aborted) {
            const errMsg = resultErrorMessage(r);
            if (
              resumeSessionId &&
              /No conversation found with session ID/i.test(errMsg)
            ) {
              // Recoverable: the sidecar pointed at a CLI session that no
              // longer exists. Clear it; the driver reimports once.
              if (piSessionId) clearCliSession(piSessionId);
              clearSystemPrompt(resumeSessionId);
              resumeMiss = true;
              void discardProcess();
              finishEpisode();
              return;
            }
            // A failed turn may leave the CLI session ending on a user
            // entry; resuming that would splice filler. Reimport next turn.
            if (piSessionId) clearCliSession(piSessionId);
            // This CLI session will never be resumed, so its stored prompt
            // is dead weight.
            clearSystemPrompt(live.cliSessionId);
            void discardProcess();
            endStreamWithError(errMsg);
            return;
          }
          // Authoritative episode usage. After a self-interrupt the result
          // is `error_during_execution` BY DESIGN — the turn content (the
          // handoff toolCall) is already accumulated; usage still applies.
          applyResultUsage(r);

          // The CLI answered a queued prompt of its own (see
          // MAX_EMPTY_CONTINUATIONS): nothing was said and nothing was
          // spent, and our prompt is still waiting. Keep reading; the turn
          // is still live for the process.
          if (
            !isError &&
            !selfInterrupted &&
            !aborted &&
            emptyContinuations < MAX_EMPTY_CONTINUATIONS &&
            outputIsEmpty(bridge.getOutput())
          ) {
            emptyContinuations++;
            live.resumeTurn();
            resetInactivityTimer();
            return;
          }

          // Sub-agents still working: this result ends a CYCLE, not the
          // episode. Leave the CLI alive and keep reading — it re-invokes the
          // model itself once they report, and emits another result. See
          // WAIT_FOR_AGENTS for the capture this is built on.
          if (
            WAIT_FOR_AGENTS &&
            !isError &&
            !selfInterrupted &&
            !aborted &&
            !agentWaitExpired &&
            agentContinuations < MAX_AGENT_CONTINUATIONS &&
            taskTracker.pendingAgents() > 0
          ) {
            agentContinuations++;
            waitingForAgents = true;
            live.resumeTurn();
            if (agentWaitTimer === undefined) {
              agentWaitTimer = setTimeout(() => {
                // Give up waiting, but let the turn end on its own content:
                // the launch markers and whatever the model already said are
                // real, and an error here would throw them away.
                endTurnOnPartialWork();
              }, AGENT_WAIT_TIMEOUT_MS);
              // A pending wait must never hold the host process open.
              agentWaitTimer.unref?.();
            }
            resetInactivityTimer();
            return;
          }

          // The turn is over. The process stays for the session's next
          // call unless the turn was interrupted for a legacy handoff (the
          // CLI transcript then ends on a rejected tool; only --resume with
          // the result pasted in can continue it).
          live.turnReported = ZERO_USAGE;
          if (selfInterrupted && !aborted) {
            void live.retire();
          } else {
            releaseProcess("turn-end");
          }
          finishEpisode();
        }
      },
    };

    // Attach: buffered lines (a handoff gap) replay first, then live ones.
    live.attach(sink);
    resetInactivityTimer();

    // Continue the parked process
    if (mode === "handoff") {
      for (const m of delta) {
        if (m?.role !== "toolResult") continue;
        live.deliverHandoffResult(
          String(m.toolCallId ?? ""),
          toHandoffResult(m),
        );
      }
    } else if (mode === "turn") {
      live.writeUser(
        piOwned ? replayPiMessages(delta) : buildResumePrompt(context),
      );
    }

    await finishedPromise;

    if (resumeMiss) return "resume-miss";

    // Push done after the episode ends (async). Pushing synchronously
    // inside handleMessageStop prevents pi from executing tools.
    // Guard with streamEnded to avoid pushing done after an error was already pushed.
    if (!streamEnded) {
      const output = bridge.getOutput();
      if (piOwned) {
        const acknowledged = [...messages, output];
        live.piHistory = {
          length: acknowledged.length,
          hash: historyHash(acknowledged),
        };
      }
      streamEnded = true;
      stream.push(episodeDoneEvent(output));
      stream.end();
    }
    return "ok";
  } finally {
    // Clean up this attempt's abort listener
    if (options?.signal && abortHandler) {
      options.signal.removeEventListener("abort", abortHandler);
    }
    // Staged prompt file is per CLI session, so it is removed here where
    // the ids are in scope — a resume-miss retry stages a second one. The
    // CLI read it at spawn; a parked process no longer needs it.
    if (staged.promptFileKey) cleanupSystemPromptFile(staged.promptFileKey);
  }
}
