/**
 * Payload builders for the two CLI-side tool markers.
 *
 * In observer mode the CLI executes its own tools and pi's transcript records
 * each one as a one-line text block that a front-end parses into an activity
 * row (`src/event-bridge.ts` owns the string shapes; this module owns what
 * goes inside them):
 *
 *   [Claude Code · <ToolName> #<toolUseId> <argsJson>]
 *   [Claude Code · result #<toolUseId> <payloadJson>]
 *
 * Both payloads are COMPLETE, PARSEABLE JSON. That is the whole point of this
 * module. The call payload used to be `JSON.stringify(input).slice(0, 120)` —
 * a blind cut through the middle of a JSON document — and the damage was not
 * cosmetic:
 *
 * - The cut lands wherever it lands, so `JSON.parse` fails on most markers
 *   and every consumer needs a fragment scanner to recover pairs (Phosphor grew
 *   ~90 lines of one, including a hand-written escape decoder, because a cut
 *   right after a backslash left an orphaned escape).
 * - It cuts the END off values, which for a file path is the ONLY part worth
 *   showing: an absolute path in a worktree spends its first 120 characters
 *   on directories, so `Read` rows read "Read cl…" instead of naming the
 *   file. Paths are clipped from the FRONT here.
 * - One bulk argument starves everything after it. `Write` sends the entire
 *   file in `content`, `Edit` sends both sides of the replacement, `Task`
 *   sends the sub-agent's whole prompt — all of them ahead of, or instead of,
 *   the fields that identify the call. Bulk fields are replaced by their
 *   measurements here (`lines`, `bytes`, `edits`), never dumped.
 *
 * The result payload gets the same treatment in reverse: the CLI publishes a
 * `tool_use_result` object on the `user` envelope with real structure —
 * `numLines`/`totalLines` for a read, `structuredPatch` for an edit,
 * `stdout`/`stderr`/`interrupted` for a command, `numFiles` for a glob — and
 * it was being thrown away in favour of a text preview. Those become typed
 * metrics plus a `summary` string a host can print verbatim.
 */

import {
  FIELD_LIMIT,
  clip,
  countLines,
} from "./tool-markers/clip.js";

export {
  RESULT_PREVIEW_LIMIT,
  buildResultPayload,
} from "./tool-markers/result-payload.js";
export type { ToolOutcome } from "./tool-markers/result-payload.js";

/**
 * Longest the whole call payload may be.
 *
 * Enforced by DROPPING trailing (lower-priority) fields, never by cutting the
 * JSON — the leading fields are the identifying ones, so what survives is
 * what a row needs. A marker is one line in pi's session file for every tool
 * the CLI runs, so the budget stays modest: 300 tools of headroom costs
 * ~200kB, and the CLI's own transcript keeps the unabridged arguments.
 */
const PAYLOAD_LIMIT = 700;

/**
 * Which arguments identify a call, per tool, in priority order.
 *
 * Anything not listed is dropped for a known tool — the CLI's own transcript
 * has the full arguments, and a marker exists to be scanned, not archived.
 * An unknown tool (MCP servers, tools added by a newer CLI) falls back to
 * every scalar argument it sent, in the order it sent them.
 */
const CALL_FIELDS: Record<string, string[]> = {
  Read: ["file_path", "offset", "limit"],
  NotebookRead: ["notebook_path"],
  Write: ["file_path"],
  Edit: ["file_path", "replace_all"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path", "cell_id", "edit_mode"],
  Bash: ["command", "description", "run_in_background", "timeout"],
  BashOutput: ["bash_id", "shell_id", "filter"],
  KillShell: ["shell_id"],
  Grep: [
    "pattern",
    "path",
    "glob",
    "type",
    "output_mode",
    "-i",
    "-n",
    "head_limit",
  ],
  Glob: ["pattern", "path"],
  LS: ["path"],
  WebFetch: ["url", "prompt"],
  WebSearch: ["query"],
  Task: ["description", "subagent_type", "prompt"],
  Agent: ["description", "subagent_type", "prompt"],
  Skill: ["command", "skill"],
  ToolSearch: ["query"],
  ExitPlanMode: ["plan"],
};

/**
 * Arguments clipped from the FRONT, keeping their tail.
 *
 * A path's information is at the end. So is a URL's, once the host is past.
 */
const TAIL_CLIPPED_FIELDS = new Set([
  "file_path",
  "notebook_path",
  "path",
  "url",
]);

/**
 * Bulk arguments, replaced by measurements instead of being shown.
 *
 * The metric names are deliberately the same ones the result payload uses,
 * so a front-end learns `lines`/`bytes` once.
 */
const MEASURED_FIELDS: Record<string, "lines" | "bytes"> = {
  content: "lines",
  new_string: "lines",
  old_string: "lines",
  plan: "lines",
};

/**
 * One argument as it should appear in a marker: a clipped string, a number, a
 * boolean, an array's length, or nothing at all.
 */
function markerValue(
  key: string,
  value: unknown,
): string | number | boolean | undefined {
  if (typeof value === "string") {
    if (value.length === 0) return undefined;
    return clip(
      value,
      FIELD_LIMIT,
      TAIL_CLIPPED_FIELDS.has(key) ? "tail" : "head",
    );
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  // An array of edits, todos or queries is worth its count. An object is not
  // worth guessing at.
  if (Array.isArray(value)) return value.length;
  return undefined;
}

/** Field order for a tool: its own table, or whatever the CLI sent. */
function fieldOrder(tool: string, input: Record<string, unknown>): string[] {
  const known = CALL_FIELDS[tool];
  if (!known) return Object.keys(input);
  // Listed fields first, in table order; nothing else for a known tool.
  return known.filter((key) => key in input);
}

/**
 * Tool-specific fields derived from bulk arguments.
 *
 * `TodoWrite` is handled entirely here: its only argument is the whole list,
 * so the useful marker is the shape of the list plus the item now in flight —
 * which is the one line of a todo update anybody reads.
 */
function derivedFields(
  tool: string,
  input: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const derived: Record<string, string | number | boolean> = {};

  if (tool === "TodoWrite") {
    const todos = Array.isArray(input.todos) ? input.todos : [];
    derived.todos = todos.length;
    let done = 0;
    let active: string | undefined;
    for (const todo of todos) {
      if (!todo || typeof todo !== "object") continue;
      const entry = todo as Record<string, unknown>;
      if (entry.status === "completed") done++;
      if (entry.status === "in_progress" && active === undefined) {
        const label = entry.activeForm ?? entry.content;
        if (typeof label === "string") active = clip(label, 80, "head");
      }
    }
    derived.done = done;
    if (active !== undefined) derived.active = active;
    return derived;
  }

  if (tool === "MultiEdit" && Array.isArray(input.edits)) {
    derived.edits = input.edits.length;
  }

  for (const [key, metric] of Object.entries(MEASURED_FIELDS)) {
    const value = input[key];
    if (typeof value !== "string" || value.length === 0) continue;
    // `Edit` sends both sides; report the one being written.
    const name =
      key === "old_string"
        ? "old_lines"
        : key === "new_string"
          ? "new_lines"
          : metric;
    if (derived[name] === undefined) derived[name] = countLines(value);
    if (key === "content" && derived.bytes === undefined) {
      derived.bytes = Buffer.byteLength(value, "utf8");
    }
  }

  return derived;
}

/**
 * Build the argument payload for a call marker.
 *
 * Returns the JSON text, or an empty string when there is nothing worth
 * saying — a zero-argument tool call, which stays `[Claude Code · Bash]`.
 * The result always parses.
 */
export function buildCallPayload(
  tool: string,
  input: Record<string, unknown> | undefined,
): string {
  if (!input || typeof input !== "object") return "";

  const derived = derivedFields(tool, input);
  const entries: Array<[string, string | number | boolean]> = [];
  for (const key of fieldOrder(tool, input)) {
    // A bulk argument is reported as its measurement instead, and a field the
    // derivation already summarised (`todos`, `edits`) must not be doubled.
    if (key in MEASURED_FIELDS || derived[key] !== undefined) continue;
    const value = markerValue(key, input[key]);
    if (value !== undefined) entries.push([key, value]);
  }
  for (const [key, value] of Object.entries(derived)) {
    entries.push([key, value]);
  }
  if (entries.length === 0) return "";

  // Add fields while they fit. The first field is the identifying one, so it
  // is shortened rather than dropped if it alone blows the budget.
  const payload: Record<string, string | number | boolean> = {};
  for (const [key, value] of entries) {
    const candidate = { ...payload, [key]: value };
    const size = JSON.stringify(candidate).length;
    if (size <= PAYLOAD_LIMIT) {
      payload[key] = value;
      continue;
    }
    if (Object.keys(payload).length > 0) break;
    if (typeof value !== "string") break;
    const room = PAYLOAD_LIMIT - JSON.stringify({ [key]: "" }).length - 8;
    if (room <= 0) break;
    payload[key] = clip(
      value,
      room,
      TAIL_CLIPPED_FIELDS.has(key) ? "tail" : "head",
    );
    break;
  }

  return Object.keys(payload).length > 0 ? JSON.stringify(payload) : "";
}
