import type { DashboardStatusCode, GoalDashboardModel } from "../goal-dashboard-model.ts";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "../text-cache.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

// mdLink is deliberately excluded: the chrome must stay neutral gray, not
// blue-tinged ("more grey than blue").
export type RenderColor = Extract<ThemeColor, "accent" | "warning" | "success" | "error" | "dim" | "muted" | "text" | "mdHeading">;

// ── §5.1 border system ──────────────────────────────────────────────────────

const H = "─";
const V = "│";

/** Box chrome: the entire frame — corners, top/bottom dashes, left/right
 * edges and interior rules — is one tone: the theme's neutral gray (muted).
 * No blue tinge: the chrome is grey, while the content inside is
 * colour-coded. */
export function frame(theme: Theme, value: string): string {
	return theme.fg("muted", value);
}

export function fit(value: string, width: number): string {
	return visibleWidth(value) > width ? truncateToWidth(value, width, "…") : value;
}

export function boxHeader(theme: Theme, width: number, left: string, right = ""): string {
	const inner = Math.max(4, width - 2);
	// One-tone frame line: corners, leading/trailing dashes and fill all carry
	// the frame color; only the brand inside stays accent.
	const l = `${frame(theme, H)} ${left}`;
	const r = right ? ` ${right} ${frame(theme, H)}` : "";
	const fixed = visibleWidth(l) + visibleWidth(r);
	if (fixed > inner - 2) {
		// Too tight: truncate the title so the right-side meta survives.
		const budget = Math.max(4, inner - visibleWidth(r) - 4);
		const l2 = `${frame(theme, H)} ${fit(left, budget)}`;
		const fill = Math.max(1, inner - visibleWidth(l2) - visibleWidth(r));
		return `${frame(theme, "╭")}${l2}${frame(theme, H.repeat(fill))}${r}${frame(theme, "╮")}`;
	}
	const fill = Math.max(1, inner - fixed);
	return `${frame(theme, "╭")}${l}${frame(theme, H.repeat(fill))}${r}${frame(theme, "╮")}`;
}

export function boxLine(theme: Theme, width: number, content: string): string {
	const inner = Math.max(2, width - 2);
	const contentFit = fit(content, inner - 1);
	const pad = Math.max(0, inner - 1 - visibleWidth(contentFit));
	return `${frame(theme, V)} ${contentFit}${" ".repeat(pad)}${frame(theme, V)}`;
}

function boxRule(theme: Theme, width: number): string {
	return frame(theme, `├${H.repeat(Math.max(1, width - 2))}┤`);
}

/** Section separator with a label and optional right-side content:
 * `├─ Tasks ──── [████░] · Sub 2/3 [██░░] ┤` (§5.1). The right content
 * (e.g. the header progress bars) always survives; the label truncates when
 * tight. Hardened so label + right never exceed the inner width: the fill is
 * `max(0, …)` and the truncation budget leaves room for the `─ ` prefix and
 * trailing space. */
export function boxSectionRule(theme: Theme, width: number, label: string, right = ""): string {
	const inner = Math.max(4, width - 2);
	const left = frame(theme, `${H} ${label} `);
	const r = right ? ` ${right} ` : "";
	let l = left;
	if (visibleWidth(left) + visibleWidth(r) > inner) {
		const budget = Math.max(4, inner - visibleWidth(r) - 3);
		l = frame(theme, `${H} ${fit(label, budget)} `);
	}
	const fill = Math.max(0, inner - visibleWidth(l) - visibleWidth(r));
	return `${frame(theme, "├")}${l}${frame(theme, H.repeat(fill))}${r}${frame(theme, "┤")}`;
}

export function boxFooter(theme: Theme, width: number, content: string, right = ""): string {
	const inner = Math.max(4, width - 2);
	// Optional right slot mirrors boxHeader's right-meta treatment (` · ─`
	// before the corner), so the auditor dot sits at the bottom-right of the
	// border. The dot survives; the hint (left content) truncates when tight.
	const r = right ? ` ${right} ${frame(theme, H)}` : "";
	if (!content && !r) {
		return frame(theme, `╰${H.repeat(inner)}╯`);
	}
	// The footer is one frame tone: leading dash, hint text and trailing fill
	// all carry the frame color, so the blue-gray spans the whole line.
	const l = content ? frame(theme, `${H} ${fit(content, Math.max(0, inner - 4 - visibleWidth(r)))}`) : "";
	const fill = Math.max(1, inner - visibleWidth(l) - visibleWidth(r));
	return `${frame(theme, "╰")}${l}${frame(theme, H.repeat(fill))}${r}${frame(theme, "╯")}`;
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

export function progressBar(theme: Theme, pct: number, barWidth: number): string {
	const safeBar = Math.max(2, barWidth);
	const filled = Math.min(safeBar, Math.max(0, Math.round((pct / 100) * safeBar)));
	// The bar is muted like the rest of the progress info: neutral-gray fill
	// with dim empty cells — no accent teal anywhere in the progress element.
	return `[${theme.fg("muted", "█".repeat(filled))}${theme.fg("dim", "░".repeat(safeBar - filled))}]`;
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
