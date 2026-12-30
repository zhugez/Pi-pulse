/** Rounded pastel boxes shared by Pi Pulse panels and dialogs. Every line fits the width it is given. */
import { homedir } from "node:os";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type PanelTheme = Pick<Theme, "fg" | "bold">;
/** For RPC hosts, which take uncolored text. */
export const PLAIN_THEME: PanelTheme = { fg: (_color, text) => text, bold: (text) => text };

export const CHARM = { flower: "✿", heart: "♡", sparkle: "✧" } as const;

export function statusIcon(status: string, theme: PanelTheme): [icon: string, color: ThemeColor] {
  switch (status.toLowerCase()) {
    case "completed":
    case "done":
      return ["✓", "success"];
    case "failed":
    case "error":
    case "cancelled":
      return ["✗", "error"];
    case "in_progress":
    case "running":
      return [theme === PLAIN_THEME ? "●" : CHARM.flower, "accent"];
    default:
      return ["○", "dim"];
  }
}

/** Share of an ellipsized path kept from its start; the rest keeps the file name visible. */
export const PATH_HEAD_SHARE = 1 / 3;

export function shortPath(path: string, cwd?: string): string {
  if (cwd && path.startsWith(`${cwd}/`)) return path.slice(cwd.length + 1);
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * Fit plain text into `width` columns, keeping `headShare` of it from the start.
 * Unlike `truncateToWidth`, adds no ANSI resets, so callers can color the result or send it over RPC.
 */
export function ellipsize(text: string, width: number, headShare = 1): string {
  const textWidth = visibleWidth(text);
  if (textWidth <= width) return text;
  if (width < 1) return "";
  const head = Math.floor((width - 1) * headShare);
  const tail = width - 1 - head;
  return `${sliceByColumn(text, 0, head, true)}…${tail > 0 ? sliceByColumn(text, textWidth - tail, tail, true) : ""}`;
}

/** Wrap plain text to at most `maxLines`, saying how many lines are hidden. */
export function wrapLimited(text: string, width: number, maxLines: number): string[] {
  const lines = wrapTextWithAnsi(text, Math.max(1, width));
  if (lines.length <= maxLines) return lines;
  const note = `… +${lines.length - maxLines} lines`;
  const last = sliceByColumn(lines[maxLines - 1] ?? "", 0, Math.max(0, width - note.length), true);
  return [...lines.slice(0, maxLines - 1), last.trimEnd() + note];
}

/** Columns a box takes from each content row: a border and a space on both sides. */
export const BOX_PADDING = 4;
/** Columns a border takes from the label set into it. */
const EDGE_PADDING = 6;

export function boxTitle(charm: string, title: string, theme: PanelTheme, color: ThemeColor = "accent"): string {
  return `${theme.fg("borderAccent", charm)} ${theme.fg(color, theme.bold(title))}`;
}

/** Join key hints for the bottom border, dropping middle ones that do not fit so the last (cancel) stays. */
export function boxHints(hints: readonly string[], width: number): string {
  const shown = [...hints];
  while (shown.length > 1 && visibleWidth(shown.join(" · ")) > width - EDGE_PADDING) {
    shown.splice(-2, 1);
  }
  return shown.join(" · ");
}

/** Horizontal box border with a label set into it, e.g. `╭─ label ────╮`. */
export function boxEdge(
  [left, right]: readonly [string, string],
  label: string,
  width: number,
  theme: PanelTheme,
  color: ThemeColor,
): string {
  const shown = truncateToWidth(label, width - EDGE_PADDING, "…");
  const fill = "─".repeat(Math.max(0, width - EDGE_PADDING + 1 - visibleWidth(shown)));
  const line = `${theme.fg(color, `${left}─`)} ${shown} ${theme.fg(color, fill + right)}`;
  return truncateToWidth(line, width, "");
}

export function boxRow(row: string, width: number, theme: PanelTheme, color: ThemeColor): string {
  const side = theme.fg(color, "│");
  const content = truncateToWidth(row, width - BOX_PADDING, "…", true);
  return truncateToWidth(`${side} ${content} ${side}`, width, "");
}

export type BoxSection = { label: string; rows: readonly string[] };

export function renderBox(
  sections: readonly BoxSection[],
  footer: string,
  width: number,
  theme: PanelTheme,
  color: ThemeColor,
): string[] {
  return [
    ...sections.flatMap(({ label, rows }, index) => [
      boxEdge(index === 0 ? ["╭", "╮"] : ["├", "┤"], label, width, theme, color),
      ...rows.map((row) => boxRow(row, width, theme, color)),
    ]),
    boxEdge(["╰", "╯"], footer, width, theme, color),
  ];
}
