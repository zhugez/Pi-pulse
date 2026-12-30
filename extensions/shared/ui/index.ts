/** Rounded pastel boxes shared by Pi Pulse panels and dialogs. Every line fits the width it is given. */
import { homedir } from "node:os";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Input, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type PanelTheme = Pick<Theme, "fg" | "bold">;
/** For RPC hosts, which take uncolored text. */
export const PLAIN_THEME: PanelTheme = { fg: (_color, text) => text, bold: (text) => text };

export const CHARM = { flower: "✿", heart: "♡", sparkle: "✧" } as const;

/** A breathing bloom for the streaming spinner: a charm swells from a dim speck to an accent flower and back. */
export function charmSpinnerFrames(theme: PanelTheme): string[] {
  return [
    theme.fg("dim", "·"),
    theme.fg("borderMuted", CHARM.sparkle),
    theme.fg("borderAccent", CHARM.sparkle),
    theme.fg("borderAccent", CHARM.flower),
    theme.fg("accent", theme.bold(CHARM.flower)),
    theme.fg("borderAccent", CHARM.flower),
    theme.fg("borderAccent", CHARM.sparkle),
    theme.fg("borderMuted", CHARM.sparkle),
  ];
}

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
export const EDGE_PADDING = 6;
/** Columns a border takes, besides `EDGE_PADDING`, from a badge set into its right end. */
export const BADGE_PADDING = 3;
/** A badge that would shorten the label below this width is left out. */
const MIN_LABEL_WIDTH = 8;

export function boxTitle(charm: string, title: string, theme: PanelTheme, color: ThemeColor = "accent"): string {
  return `${theme.fg("borderAccent", charm)} ${theme.fg(color, theme.bold(title))}`;
}

/** Below this row width the search label gives its columns to the input. */
const MIN_WIDTH_FOR_SEARCH_LABEL = 24;

export function searchRow(input: Input, width: number, theme: PanelTheme): string {
  const label =
    width < MIN_WIDTH_FOR_SEARCH_LABEL
      ? ""
      : `${theme.fg("borderAccent", CHARM.sparkle)} ${theme.fg("accent", "Search")} `;
  return label + (input.render(Math.max(1, width - visibleWidth(label)))[0] ?? "");
}

/** Join key hints for the bottom border, dropping middle ones that do not fit so the last (cancel) stays. */
export function boxHints(hints: readonly string[], width: number): string {
  const shown = [...hints];
  while (shown.length > 1 && visibleWidth(shown.join(" · ")) > width - EDGE_PADDING) {
    shown.splice(-2, 1);
  }
  return shown.join(" · ");
}

/** Horizontal box border with a label set into it, e.g. `╭─ label ────╮` or `╭─ label ── badge ─╮`. */
export function boxEdge(
  [left, right]: readonly [string, string],
  label: string,
  width: number,
  theme: PanelTheme,
  color: ThemeColor,
  badge = "",
): string {
  const room = width - EDGE_PADDING - (badge ? visibleWidth(badge) + BADGE_PADDING : 0);
  if (badge && room < Math.min(visibleWidth(label), MIN_LABEL_WIDTH)) {
    return boxEdge([left, right], label, width, theme, color);
  }
  const shown = truncateToWidth(label, room, "…");
  const fill = "─".repeat(Math.max(0, room + 1 - visibleWidth(shown)));
  const end = badge ? `${theme.fg(color, fill)} ${badge} ${theme.fg(color, `─${right}`)}` : theme.fg(color, fill + right);
  const line = `${theme.fg(color, `${left}─`)} ${shown} ${end}`;
  return truncateToWidth(line, width, "");
}

export function boxRow(row: string, width: number, theme: PanelTheme, color: ThemeColor): string {
  const side = theme.fg(color, "│");
  const content = truncateToWidth(row, width - BOX_PADDING, "…", true);
  return truncateToWidth(`${side} ${content} ${side}`, width, "");
}

export type BoxSection = { label: string; rows: readonly string[]; badge?: string };

export function renderBox(
  sections: readonly BoxSection[],
  footer: string,
  width: number,
  theme: PanelTheme,
  color: ThemeColor,
): string[] {
  return [
    ...sections.flatMap(({ label, rows, badge }, index) => [
      boxEdge(index === 0 ? ["╭", "╮"] : ["├", "┤"], label, width, theme, color, badge),
      ...rows.map((row) => boxRow(row, width, theme, color)),
    ]),
    boxEdge(["╰", "╯"], footer, width, theme, color),
  ];
}

/** Below this width a status box gives its border columns to the text. */
const MIN_STATUS_BOX_WIDTH = 24;

/** Always-visible status rows in a box. `rowsAt` wraps them to the width it is given, so nothing is cut. */
export function renderStatusBox(
  label: string,
  rowsAt: (width: number) => readonly string[],
  width: number,
  theme: PanelTheme,
): string[] {
  if (width < MIN_STATUS_BOX_WIDTH) return [...rowsAt(width)];
  const rows = rowsAt(width - BOX_PADDING);
  return rows.length
    ? renderBox([{ label, rows }], theme.fg("borderAccent", CHARM.flower), width, theme, "borderAccent")
    : [];
}
