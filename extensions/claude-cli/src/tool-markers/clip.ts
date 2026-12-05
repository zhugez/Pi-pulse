/** Longest a single argument value may be, after clipping. */
export const FIELD_LIMIT = 200;

/**
 * Clip one value, keeping its newlines.
 *
 * Collapsing whitespace here would spend less of the budget on a shell
 * heredoc, and it costs more than it saves: a front-end picks the OPERATIVE
 * line out of a multi-line command (skipping the `cd`/`export` preamble) and
 * counts the rest as "+N more". Flattened to one line, that logic sees a
 * single line and puts the setup on the row instead of the work. The marker
 * stays one line regardless — `JSON.stringify` escapes the newlines.
 */
export function clip(value: string, limit: number, keep: "head" | "tail"): string {
  const text = value.trim();
  if (text.length <= limit) return text;
  return keep === "tail"
    ? `…${text.slice(-(limit - 1))}`
    : `${text.slice(0, limit - 1)}…`;
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  // A trailing newline does not start a line.
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split("\n").length;
}
