/**
 * Unified dashboard renderer (plan §5, §4).
 *
 * Renders the shared dashboard view model (goal-dashboard-model.ts) as the
 * compact above-editor widget, the expanded full dashboard (which replaces the
 * task overlay), and the unfocused panel. Pure presentation: all data comes
 * from the model; this file owns the §5 visual spec (borders, status symbols,
 * progress bars, responsive layouts, width-safe ANSI/Unicode handling) and
 * must never emit a line wider than the requested terminal width.
 *
 * Layout modes (§5.5): wide ≥100, medium 70–99, narrow 50–69, minimal <50.
 */

import { type GoalCommands, commandHint } from "../goal-controls.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { boxFooter, boxHeader, boxLine, frame, muted } from "./goal-dashboard-renderer/box-chrome.ts";
import { truncateToWidth } from "./text-cache.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
export { renderCompactDashboard } from "./goal-dashboard-renderer/compact-dashboard.ts";
export { renderActivityBlock, renderCurrentTaskBlock, renderExpandedDashboard } from "./goal-dashboard-renderer/expanded-dashboard.ts";
export { renderAuditResultCard, renderAuditorDashboard } from "./goal-dashboard-renderer/audit-dashboard.ts";

// ── UNFOCUSED PANEL (§4.3) ──────────────────────────────────────────────────

/**
 * Shown when open goals exist but none is focused. The widget's default
 * no-goal branch renders nothing (surfaces without goals).
 */
export function renderUnfocusedDashboard(openGoalCount: number, theme: Theme, width: number, commands?: GoalCommands): string[] {
	const safeWidth = Math.max(10, width);
	const lines: string[] = [];
	lines.push(boxHeader(theme, safeWidth, frame(theme, "goal ─ Goal focus required")));
	const goals = openGoalCount === 1 ? "1 open goal is available." : `${openGoalCount} open goals are available.`;
	lines.push(boxLine(theme, safeWidth, muted(theme, goals)));
	lines.push(boxLine(theme, safeWidth, muted(theme, `Run ${commandHint("goal-focus", commands)} to choose the goal for this session.`)));
	lines.push(boxFooter(theme, safeWidth, ""));
	return lines;
}

// ── width safety net (defense in depth) ─────────────────────────────────────

/** Clamp every rendered line to the terminal width (used by the component). */
export function clampLinesToWidth(lines: string[], width: number): string[] {
	return lines.map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width, "…") : line));
}

