import { FIELD_LIMIT, clip, countLines } from "./clip.js";

/** Longest a `summary` string may be. */
const SUMMARY_LIMIT = 160;

/**
 * Cap on the forwarded result preview. The full output lives in the CLI's
 * own transcript; this preview exists so a front-end can show "what came
 * back" without pi's session file growing by megabytes on a 300-tool
 * session. `length` in the payload always reports the uncapped size.
 */
export const RESULT_PREVIEW_LIMIT = 2000;

/** What the bridge knows about one finished CLI-side tool call. */
export interface ToolOutcome {
  /** Claude tool name from the paired call marker, when the bridge has it. */
  tool?: string;
  isError: boolean;
  /** The `tool_result` content, flattened to text. */
  text: string;
  /** The envelope's `tool_use_result`, when the CLI published one. */
  detail?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function basename(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** `+3 -1` from a `structuredPatch`, the shape `Edit`/`Write` report. */
function patchStats(detail: Record<string, unknown>): {
  added: number;
  removed: number;
} | null {
  const hunks = detail.structuredPatch;
  if (!Array.isArray(hunks)) return null;
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    const lines = asRecord(hunk)?.lines;
    if (!Array.isArray(lines)) continue;
    for (const line of lines) {
      if (typeof line !== "string") continue;
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
    }
  }
  return { added, removed };
}

/**
 * Metrics and a one-line summary for a finished tool call.
 *
 * Keyed off the CLI's `tool_use_result` shapes, verified against a live
 * `claude --output-format stream-json` capture (2026-09-09, claude 2.1.x):
 *
 *   Read   {type:"text", file:{filePath, numLines, startLine, totalLines}}
 *   Write  {type:"create", filePath, content, structuredPatch}
 *   Edit   {filePath, structuredPatch:[{lines:[…]}], replaceAll}
 *   Bash   {stdout, stderr, interrupted, isImage}          (string on error)
 *   Grep   {mode, numFiles, filenames, numLines, totalLines}
 *   Glob   {filenames, numFiles, totalMatches, truncated, durationMs}
 *
 * Every branch is optional: a CLI that publishes no `tool_use_result`, or a
 * tool whose shape is new, falls through to counting the text. Nothing here
 * may throw — a marker is written inside a turn.
 */
function describeOutcome(outcome: ToolOutcome): {
  metrics: Record<string, string | number | boolean>;
  summary?: string;
} {
  const metrics: Record<string, string | number | boolean> = {};
  const detail = asRecord(outcome.detail);
  const tool = outcome.tool ?? "";

  // An error reported as a bare string ("Error: Exit code 1\n…") is the CLI's
  // shape for a failed Bash, and the only place the exit code appears.
  const errorText =
    typeof outcome.detail === "string" && outcome.detail.length > 0
      ? outcome.detail
      : outcome.text;
  if (outcome.isError) {
    const exit = /(?:^|\n)(?:Error:\s*)?Exit code (\d+)/.exec(errorText);
    if (exit) metrics.exitCode = Number(exit[1]);
    // First non-empty line, minus the CLI's own "Error:" and exit-code
    // preamble: what is left is the message worth putting on a row.
    const message = errorText
      .split("\n")
      .map((line) => line.replace(/^Error:\s*/, "").trim())
      .filter((line) => line.length > 0 && !/^Exit code \d+$/.test(line))[0];
    if (message) metrics.error = clip(message, SUMMARY_LIMIT, "head");
    const summary =
      metrics.exitCode !== undefined
        ? `exit ${metrics.exitCode}${metrics.error ? ` · ${metrics.error}` : ""}`
        : typeof metrics.error === "string"
          ? metrics.error
          : "failed";
    return { metrics, summary: clip(summary, SUMMARY_LIMIT, "head") };
  }

  const file = asRecord(detail?.file);
  if (file) {
    // Read: the file's own numbers, which say more than the text preview
    // (whose line numbers the CLI has already stamped in).
    const path = typeof file.filePath === "string" ? file.filePath : undefined;
    if (path) metrics.path = clip(path, FIELD_LIMIT, "tail");
    const lines = num(file.numLines);
    const total = num(file.totalLines);
    const start = num(file.startLine);
    if (lines !== undefined) metrics.lines = lines;
    if (total !== undefined) metrics.totalLines = total;
    let summary: string | undefined;
    if (lines !== undefined && total !== undefined && lines < total) {
      const from = start ?? 1;
      summary = `lines ${from}-${from + lines - 1} of ${total}`;
    } else if (lines !== undefined) {
      summary = plural(lines, "line");
    }
    return { metrics, summary };
  }

  if (detail && (typeof detail.stdout === "string" || tool === "Bash")) {
    const stdout = typeof detail.stdout === "string" ? detail.stdout : "";
    const stderr = typeof detail.stderr === "string" ? detail.stderr : "";
    metrics.lines = countLines(stdout);
    metrics.bytes = Buffer.byteLength(stdout, "utf8");
    if (stderr.length > 0) metrics.stderrLines = countLines(stderr);
    if (detail.interrupted === true) metrics.interrupted = true;
    const parts: string[] = [];
    parts.push(
      metrics.lines === 0
        ? "no output"
        : `${plural(metrics.lines, "line")} out`,
    );
    if (metrics.stderrLines !== undefined) {
      parts.push(`${metrics.stderrLines} on stderr`);
    }
    if (metrics.interrupted) parts.push("interrupted");
    return { metrics, summary: parts.join(" · ") };
  }

  const patch = detail ? patchStats(detail) : null;
  if (detail && patch && (patch.added > 0 || patch.removed > 0)) {
    const path =
      typeof detail.filePath === "string" ? detail.filePath : undefined;
    if (path) metrics.path = clip(path, FIELD_LIMIT, "tail");
    metrics.added = patch.added;
    metrics.removed = patch.removed;
    const where = path ? ` in ${basename(path)}` : "";
    return { metrics, summary: `+${patch.added} -${patch.removed}${where}` };
  }

  if (detail && detail.type === "create") {
    const path =
      typeof detail.filePath === "string" ? detail.filePath : undefined;
    const content = typeof detail.content === "string" ? detail.content : "";
    if (path) metrics.path = clip(path, FIELD_LIMIT, "tail");
    metrics.lines = countLines(content);
    metrics.bytes = Buffer.byteLength(content, "utf8");
    return {
      metrics,
      summary: `created${path ? ` ${basename(path)}` : ""} · ${plural(metrics.lines, "line")}`,
    };
  }

  if (detail && Array.isArray(detail.filenames)) {
    // Glob and Grep both report `filenames`; Grep in content mode also
    // reports the matching lines, which is the number that matters there.
    const files = num(detail.numFiles) ?? detail.filenames.length;
    const matches = num(detail.numLines);
    metrics.files = files;
    if (matches !== undefined) metrics.matches = matches;
    const duration = num(detail.durationMs);
    if (duration !== undefined) metrics.durationMs = duration;
    // NOT `truncated`: that key belongs to the text preview at the bottom of
    // the payload, and the two truncations mean different things.
    if (detail.truncated === true) metrics.filesTruncated = true;
    const summary =
      matches !== undefined && files === 0
        ? plural(matches, "match", "matches")
        : matches !== undefined && matches > 0
          ? `${plural(matches, "match", "matches")} in ${plural(files, "file")}`
          : plural(files, "file");
    return { metrics, summary };
  }

  // Nothing structured: count what came back. Still beats silence — a row
  // can say "12 lines" instead of nothing at all.
  const lines = countLines(outcome.text);
  if (lines > 0) {
    metrics.lines = lines;
    return { metrics, summary: plural(lines, "line") };
  }
  return { metrics, summary: outcome.text.length > 0 ? undefined : "empty" };
}

/**
 * Build the payload for a result marker: status, the tool it belongs to,
 * typed metrics, a printable `summary`, and a capped text preview.
 *
 * Key order is stable and additive — a consumer reads the keys it knows.
 */
export function buildResultPayload(
  outcome: ToolOutcome,
): Record<string, unknown> {
  const { metrics, summary } = describeOutcome(outcome);
  const payload: Record<string, unknown> = {
    status: outcome.isError ? "error" : "ok",
  };
  if (outcome.tool) payload.tool = outcome.tool;
  if (summary) payload.summary = summary;
  Object.assign(payload, metrics);
  payload.preview = outcome.text.slice(0, RESULT_PREVIEW_LIMIT);
  payload.length = outcome.text.length;
  if (outcome.text.length > RESULT_PREVIEW_LIMIT) payload.truncated = true;
  return payload;
}
