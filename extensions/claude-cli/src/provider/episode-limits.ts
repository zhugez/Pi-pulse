
/**
 * Inactivity timeout. CLI-side tool executions (web search, user MCP
 * servers, sub-agents) can be silent on stdout for minutes, so the default
 * is generous and overridable via PI_CLAUDE_CLI_TIMEOUT_MS.
 */
export const INACTIVITY_TIMEOUT_MS =
  Number(process.env.PI_CLAUDE_CLI_TIMEOUT_MS) > 0
    ? Number(process.env.PI_CLAUDE_CLI_TIMEOUT_MS)
    : 300_000;

/**
 * BACKGROUND SUB-AGENTS REPORT BACK, AND THIS IS WHY THEY DIDN'T.
 *
 * The CLI answers a background `Agent` call in milliseconds with "Async agent
 * launched successfully… you will be notified when it completes", and the
 * model — correctly, per its own tool contract — ends its turn to wait. The
 * CLI then emits `result` for that turn WHILE the agents keep running.
 * Killing on that first result is what made every fan-out a dead end: the
 * agents died mid-tool-call, their reports were never written, and the turn
 * closed on "Now waiting on the three investigation agents".
 *
 * The loop the host was assumed to owe the CLI turned out to be the CLI's
 * own. Captured 2026-08-28 on claude 2.1.231, holding the process open past
 * `result`: the sub-agent finished at +25s, `task_notification` carried its
 * report, the CLI re-invoked the model unprompted, and it answered with the
 * findings and emitted a SECOND `result`. Nothing was written to stdin to
 * make that happen.
 *
 * So the fix is to stop killing: while `pendingAgents()` is non-zero, a
 * `result` is a cycle boundary, not the end of the episode. Two bounds keep a
 * runaway fan-out from holding a turn open forever — the inactivity timer
 * (which `task_progress` keeps resetting for as long as agents do real work)
 * and the wall clock below.
 */
export const WAIT_FOR_AGENTS = process.env.PI_CLAUDE_CLI_NO_AGENT_WAIT !== "1";

/** Hard ceiling on holding a turn open for sub-agents. */
export const AGENT_WAIT_TIMEOUT_MS =
  Number(process.env.PI_CLAUDE_CLI_AGENT_WAIT_MS) > 0
    ? Number(process.env.PI_CLAUDE_CLI_AGENT_WAIT_MS)
    : 900_000;

/**
 * Backstop on continuation cycles. Each completing agent costs one, and an
 * agent may launch more; this only exists so a pathological loop cannot spin
 * without end.
 */
export const MAX_AGENT_CONTINUATIONS = 32;

/**
 * THE CLI CAN ANSWER A PROMPT THAT IS NOT OURS, AND THAT USED TO EAT A TURN.
 *
 * On `--resume` the CLI drains its own queue first. A session whose previous
 * turn launched a background task gets a `<task-notification>` enqueued ahead
 * of our prompt ("background shell command task(s) from the previous session
 * have no completion record") — orphaned because the pre-0.7.0 provider
 * exited the CLI at the end of every turn. The CLI dequeues the notification,
 * decides it needs no reply, and emits `result` in under a second, having
 * never called the model. Our prompt is still queued behind it.
 *
 * Ending the episode on that `result` is what made the user's first message
 * (and often the second) do nothing: pi got an assistant message with empty
 * content and zero tokens, and the CLI transcript was left ending on an
 * unanswered user entry — so the NEXT `--resume` spliced "Continue from where
 * you left off." / "No response requested." filler in to repair it. That
 * filler changes the cached prefix, so the whole conversation re-billed as
 * cache WRITE. Captured 2026-09-01 on claude 2.1.258: 329,944 cache-creation
 * tokens and zero cache read on the repairing resume, against ~400 write /
 * ~315k read on every healthy cycle of the same session.
 *
 * So a `result` that carried no content AND spent no tokens is a cycle
 * boundary, not the end of the episode (agustinsacco/claude-cli#33,
 * folded in here). A persistent process makes the orphaning rare — the
 * process that launched the task usually still runs — but a retire-and-resume
 * can still hit it. Bounded below, and by the inactivity timer, which still
 * fires if the CLI has genuinely gone quiet.
 */
export const MAX_EMPTY_CONTINUATIONS = 4;

/**
 * How long a parked CLI process waits for the next turn before it is retired
 * (PI_CLAUDE_CLI_KEEPALIVE_MS; `0`/`off` parks nothing — the process ends at
 * `result` as before 0.7.0, and only handoffs keep it alive). The default is
 * ten minutes: long enough to span a user reading an answer, short enough
 * that an abandoned session does not hold ~200 MB for an afternoon. The next
 * turn after a retire resumes the CLI session on disk as before.
 */
export const DEFAULT_KEEPALIVE_MS = 600_000;

export function keepaliveMs(): number {
  const raw = (process.env.PI_CLAUDE_CLI_KEEPALIVE_MS ?? "")
    .trim()
    .toLowerCase();
  if (raw === "") return DEFAULT_KEEPALIVE_MS;
  if (raw === "0" || raw === "off" || raw === "false" || raw === "none")
    return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_KEEPALIVE_MS;
}

/**
 * Ceiling on a process blocked in a proxied handoff with no pi call coming
 * back (pi aborted the tool, crashed, or moved on). Sub-agent handoffs run
 * for a long time legitimately, so this is generous; the process is
 * interrupted and retired when it fires.
 */
export const HANDOFF_WAIT_MS =
  Number(process.env.PI_CLAUDE_CLI_HANDOFF_WAIT_MS) > 0
    ? Number(process.env.PI_CLAUDE_CLI_HANDOFF_WAIT_MS)
    : 1_800_000;

/** Kill switch for the proxied handoff (falls back to interrupt-and-resume). */
export function handoffProxyAllowed(): boolean {
  return process.env.PI_CLAUDE_CLI_HANDOFF_PROXY !== "0";
}
