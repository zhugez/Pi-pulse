import {
  buildPrompt,
  buildSystemPrompt,
  buildResumePrompt,
} from "../prompt-builder.js";
import { resolveSystemPromptMode } from "../system-prompt-mode.js";
import { usesPiContext, assertContextPolicy } from "../context-policy.js";
import {
  spawnClaude,
  captureStderr,
  registerProcess,
} from "../process-manager.js";
import { resolveCliThinking } from "../thinking-config.js";
import { resolveAutocompact } from "../autocompact.js";
import {
  getCliSession,
  setCliSession,
  clearCliSession,
  getSystemPrompt,
  setSystemPrompt,
  clearSystemPrompt,
} from "../session-map.js";
import { writeSessionMcpConfig } from "../mcp-config.js";
import { CliProcess, takeParkedCliProcess } from "../cli-process.js";
import { handoffSecretFile } from "../handoff-broker.js";
import { randomUUID } from "node:crypto";
import { historyHash, replayPiMessages } from "../pi-context.js";
import { handoffProxyAllowed } from "./episode-limits.js";
import type { CliAttemptContext } from "./attempt-options.js";
import { cliSessionIsStale, deltaMessages } from "./pi-history.js";

/** The live process an attempt runs its episode on, and how it got it. */
export type AcquiredProcess = {
  live: CliProcess;
  mode: "spawn" | "turn" | "handoff";
  messages: any[];
  delta: any[];
  resumeSessionId: string | undefined;
};

/**
 * Steps 1-2 of an attempt: reuse the session's parked process when this call
 * continues it, or spawn one. `staged.promptFileKey` is set before the spawn
 * so the caller's `finally` removes the staged prompt even if the spawn throws.
 */
export async function acquireCliProcess(
  {
    model,
    context,
    options,
    piOwned,
  }: Pick<CliAttemptContext, "model" | "context" | "options" | "piOwned">,
  forceFullReplay: boolean,
  staged: { promptFileKey?: string },
): Promise<AcquiredProcess> {
  let cli: CliProcess | undefined;
  // The pi session, for parking.
  const piSessionId = options?.sessionId;

  const cwd = options?.cwd ?? process.cwd();
  if (piOwned && piSessionId) {
    const oldId = getCliSession(piSessionId);
    if (oldId) {
      clearCliSession(piSessionId);
      clearSystemPrompt(oldId);
    }
  }
  const messages = context.messages as any[];
  const stale = cliSessionIsStale(messages);
  const delta = deltaMessages(messages);
  const thinking = resolveCliThinking(
    model,
    options?.reasoning,
    options?.thinkingBudgets,
  );
  const systemPromptMode = piOwned ? "pi" : resolveSystemPromptMode();
  const piContext = usesPiContext();
  // Never attach a new context policy to a transcript that still carries
  // the other loader's instructions. Leave that session available under
  // its original policy; the host/user must start a fresh pi session.
  const mappedContextId =
    !piOwned && piSessionId ? getCliSession(piSessionId) : undefined;
  if (mappedContextId && !stale && !forceFullReplay) {
    assertContextPolicy(getSystemPrompt(mappedContextId), piContext);
  }
  const autocompact = resolveAutocompact();
  const handoffSocketPath = options?.mcpConfig?.handoffSocket
    ? await options.mcpConfig.handoffSocket
    : undefined;
  // The proxy needs a pi session to route the continuation back to.
  const allowHandoff =
    handoffProxyAllowed() && !!piSessionId && !!handoffSocketPath;
  // Thinking is deliberately absent: a live process takes a new level
  // through control requests (step 1), so changing it mid-session no
  // longer costs a respawn and a full-history replay.
  const signature = JSON.stringify([
    model.id,
    systemPromptMode,
    piContext,
    piOwned ? context.systemPrompt : null,
    cwd,
    options?.mcpConfigPath ?? null,
    options?.mcpConfig?.schemaPath ?? null,
    options?.mcpConfig?.version ?? null,
    handoffSocketPath ?? null,
    autocompact ?? null,
    allowHandoff,
    process.env.PI_CLAUDE_CLI_SETTINGS ?? null,
  ]);

  // ---- 1. Reuse the session's parked process when this call continues it
  let mode: "spawn" | "turn" | "handoff" = "spawn";
  const parkedCli = piSessionId
    ? takeParkedCliProcess(piSessionId)
    : undefined;
  if (parkedCli) {
    const checkpoint = parkedCli.piHistory;
    const historyMatches =
      !piOwned ||
      (!!checkpoint &&
        messages.length >= checkpoint.length &&
        historyHash(messages.slice(0, checkpoint.length)) ===
          checkpoint.hash);
    if (
      !forceFullReplay &&
      !stale &&
      historyMatches &&
      parkedCli.signature === signature
    ) {
      const toolResults = delta.filter((m) => m?.role === "toolResult");
      const userMessages = delta.filter((m) => m?.role === "user");
      if (parkedCli.turnActive) {
        // Blocked in a proxied handoff: only pi's results for exactly
        // those tool calls can continue the turn in-process.
        const ids = toolResults.map((m) => String(m.toolCallId ?? ""));
        if (
          toolResults.length === delta.length &&
          parkedCli.canContinueHandoff(ids)
        ) {
          mode = "handoff";
        }
      } else if (toolResults.length === 0 && userMessages.length > 0) {
        mode = "turn";
      }
    }
    // A new user turn runs at the level pi asks for now. A handoff keeps
    // the turn it is continuing: the CLI reads thinking once per user
    // turn, so a change made mid-turn applies from the next one.
    if (mode === "turn" && !(await parkedCli.applyThinking(thinking))) {
      mode = "spawn";
    }
    if (mode === "spawn") {
      // Different spawn parameters, stale history, or a delta the live
      // process cannot take: end it cleanly and start over via --resume.
      await parkedCli.retire();
    } else {
      cli = parkedCli;
    }
  }

  // ---- 2. Or spawn
  let resumeSessionId: string | undefined;
  let newCliId: string | undefined;
  if (!cli) {
    // One CLI session per pi session, resumed across turns and restarts.
    // Resume only when a mapping exists AND the CLI session is not behind
    // pi's history (a foreign-provider turn after our last one means the
    // CLI never saw that exchange). Anything else — first turn, fork,
    // model switch, lost sidecar, resume miss — is one reimport.
    const mappedCliId =
      !piOwned && piSessionId ? getCliSession(piSessionId) : undefined;
    resumeSessionId =
      !forceFullReplay && mappedCliId && !stale ? mappedCliId : undefined;
    // Fresh sessions get a provider-minted id, never pi's: the CLI refuses
    // a --session-id it has already seen, and forks reuse pi ids.
    newCliId = resumeSessionId ? undefined : randomUUID();
    const cliSessionId = (resumeSessionId ?? newCliId)!;
    staged.promptFileKey = cliSessionId;

    // Resume sends only the delta since the last assistant turn (new user
    // text, handoff tool results). Create/import sends the full history.
    const prompt = piOwned
      ? replayPiMessages(messages)
      : resumeSessionId
        ? buildResumePrompt(context)
        : buildPrompt(context);
    // The CLI does not keep --system-prompt across --resume, so it goes on
    // EVERY spawn. On resume, replay the stored bytes rather than rebuilding
    // them: an identical prompt keeps the cached prefix, a drifted one
    // re-bills the whole transcript as cache write. See src/session-map.ts.
    const storedSystemPrompt = resumeSessionId
      ? getSystemPrompt(resumeSessionId)
      : undefined;
    const systemPrompt =
      storedSystemPrompt ??
      buildSystemPrompt(context, cwd, systemPromptMode);

    // The MCP config names this CLI session so proxied tool calls route
    // back here. A verbatim mcpConfigPath (tests, legacy hosts) wins.
    const mcpConfigPath =
      options?.mcpConfigPath ??
      (options?.mcpConfig
        ? writeSessionMcpConfig(
            cliSessionId,
            options.mcpConfig.schemaPath,
            allowHandoff ? handoffSocketPath : undefined,
            allowHandoff ? handoffSecretFile() : undefined,
          )
        : undefined);

    const proc = spawnClaude(model.id, systemPrompt || undefined, {
      cwd,
      signal: options?.signal,
      thinking,
      mcpConfigPath,
      resumeSessionId,
      newSessionId: newCliId,
      systemPromptMode,
    });
    // Record the mapping as soon as the session exists on disk. On a turn
    // that later errors, the mapping is cleared so the next turn reimports.
    if (!piOwned && piSessionId && newCliId)
      setCliSession(piSessionId, newCliId);
    // Store the created prompt so every later turn re-passes these exact
    // bytes. Without it, resume falls back to a rebuild that can drift.
    if (!piOwned && newCliId && systemPrompt)
      setSystemPrompt(newCliId, systemPrompt);
    const getStderr = captureStderr(proc);
    // Register in global process registry for teardown cleanup
    registerProcess(proc);

    cli = new CliProcess(proc, {
      cliSessionId,
      signature,
      allowHandoff,
      getStderr,
      thinking,
    });
    cli.writeUser(prompt);
  }

  return { live: cli, mode, messages, delta, resumeSessionId };
}
