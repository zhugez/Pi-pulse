import type { DashboardStatusCode, GoalDashboardModel } from "../goal-dashboard-model.ts";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "../text-cache.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import { boxEdge, boxRow, boxTitle, CHARM } from "../../../shared/ui/index.ts";
import { formatBudget } from "../goal-dashboard-model.ts";

export type RenderColor = Extract<ThemeColor, "accent" | "warning" | "success" | "error" | "dim" | "muted" | "text" | "mdHeading">;

// ── §5.1 border system ──────────────────────────────────────────────────────

const BORDER = "borderMuted";

export function fit(value: string, width: number): string {
	return visibleWidth(value) > width ? truncateToWidth(value, width, "…") : value;
}

export function boxHeader(theme: Theme, width: number, title: string, badge = ""): string {
	return boxEdge(["╭", "╮"], title, width, theme, BORDER, badge);
}

export function boxLine(theme: Theme, width: number, content: string): string {
	return boxRow(content, width, theme, BORDER);
}

/** Section separator with an optional progress badge: `├─ ✧ Tasks ──── [████░] ─┤` (§5.1). */
export function boxSectionRule(theme: Theme, width: number, label: string, badge = ""): string {
	return boxEdge(["├", "┤"], boxTitle(CHARM.sparkle, label, theme), width, theme, BORDER, badge);
}

export function boxFooter(theme: Theme, width: number, hint: string, badge = ""): string {
	const label = hint ? dim(theme, hint) : theme.fg("borderAccent", CHARM.flower);
	return boxEdge(["╰", "╯"], label, width, theme, BORDER, badge);
}

/** `✿ Goal · title`, with a heart once the goal is complete. */
export function goalTitle(theme: Theme, model: GoalDashboardModel): string {
	const done = model.status.code === "complete";
	return boxTitle(done ? CHARM.heart : CHARM.flower, `Goal · ${model.title}`, theme, done ? "success" : "accent");
}

// ── §5.2 status colors ──────────────────────────────────────────────────────

const STATUS_COLOR: Record<DashboardStatusCode, RenderColor> = {
	running: "accent",
	idle: "muted",
	paused: "muted",
	blocked: "error",
	budget_limited: "mdHeading",
	complete: "success",
};

/**
 * Widget status line — footer-status parity: `goal: <label> [<usage>] (+N open)`.
 * Same terminology/format as the pi footer status line (goal-core statusLabel +
 * usage bracket), without the objective preview (the header title shows it) and
 * without the old `Focused: yes` / `Other goals: N` bits. The open-goals count
 * appears only when other open goals exist.
 */
export function statusLine(theme: Theme, model: GoalDashboardModel): string {
	const color = STATUS_COLOR[model.status.code];
	const usage = model.usage.footerBits ? ` [${model.usage.footerBits}]` : "";
	const open = model.otherOpenGoals > 0 ? ` (+${model.otherOpenGoals} open)` : "";
	return `${theme.fg(color, `goal: ${model.status.footerLabel}`)}${muted(theme, `${usage}${open}`)}`;
}

// ── §5.3 progress bars ──────────────────────────────────────────────────────

export function progressBar(theme: Theme, pct: number, barWidth: number, color: RenderColor = pct >= 100 ? "success" : "accent"): string {
	const safeBar = Math.max(2, barWidth);
	const filled = Math.min(safeBar, Math.max(0, Math.round((pct / 100) * safeBar)));
	return `[${theme.fg(color, "█".repeat(filled))}${theme.fg("dim", "░".repeat(safeBar - filled))}]`;
}

/** Fuel gauge and amount: amber until the budget is exhausted, then soft red. */
export function budgetLine(theme: Theme, budget: { used: number; total: number }, barWidth: number): string {
	const fuel: RenderColor = budget.used >= budget.total ? "error" : "mdHeading";
	const bar = progressBar(theme, budget.total > 0 ? (budget.used / budget.total) * 100 : 0, barWidth, fuel);
	return `${muted(theme, "Budget")} ${bar} ${theme.fg(fuel, formatBudget(budget.used, budget.total))}`;
}

// ── Layout modes (§5.5) ─────────────────────────────────────────────────────

type LayoutMode = "wide" | "medium" | "narrow" | "minimal";

export function layoutMode(width: number): LayoutMode {
	if (width >= 100) return "wide";
	if (width >= 70) return "medium";
	if (width >= 50) return "narrow";
	return "minimal";
}

interface LayoutSpec {
	barWidth: number;
	/** Compact progress bar width inside the Tasks header row (bar at the end). */
	headerBarWidth: number;
	/** Subtask progress bar width inside the Tasks header row, beside the task
	 * bar (wide/medium/narrow; minimal omits the segment — unused there). */
	subtaskBarWidth: number;
	showPath: boolean;
	showPauseAction: boolean;
	footerHint: string;
}

export function specFor(mode: LayoutMode): LayoutSpec {
	switch (mode) {
		case "wide":
			return { barWidth: 26, headerBarWidth: 8, subtaskBarWidth: 4, showPath: true, showPauseAction: true, footerHint: "Ctrl+Shift+T: expand tasks" };
		case "medium":
			return { barWidth: 18, headerBarWidth: 6, subtaskBarWidth: 3, showPath: true, showPauseAction: true, footerHint: "Ctrl+Shift+T: expand tasks" };
		case "narrow":
			return { barWidth: 12, headerBarWidth: 5, subtaskBarWidth: 2, showPath: false, showPauseAction: false, footerHint: "Ctrl+Shift+T: expand" };
		case "minimal":
			return { barWidth: 8, headerBarWidth: 4, subtaskBarWidth: 2, showPath: false, showPauseAction: false, footerHint: "Ctrl+Shift+T: expand" };
	}
}

// ── shared row helpers ──────────────────────────────────────────────────────

export function muted(theme: Theme, value: string): string {
	return theme.fg("muted", value);
}

export function dim(theme: Theme, value: string): string {
	return theme.fg("dim", value);
}

export function accent(theme: Theme, value: string): string {
	return theme.fg("accent", value);
}

export function success(theme: Theme, value: string): string {
	return theme.fg("success", value);
}

/** Pastel accent helpers (§5): amber for tasks, teal for current/progress,
 * muted gray for chrome, soft red for blockers, muted green for complete. */
export function amber(theme: Theme, value: string): string {
	return theme.fg("mdHeading", value);
}
