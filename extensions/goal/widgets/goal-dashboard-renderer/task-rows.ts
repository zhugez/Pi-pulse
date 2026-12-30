import type { DashboardTaskNode, TaskListViewport } from "../goal-dashboard-model.ts";
import type { GoalActivityItem } from "../../goal-activity.ts";
import { type RenderColor, accent, amber, boxLine, dim, fit, muted } from "./box-chrome.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { wrapTextWithAnsi } from "../text-cache.ts";
import { BOX_PADDING } from "../../../shared/ui/index.ts";

// ── task tree rows (§9.2) ───────────────────────────────────────────────────

/** Task rows use the dashboard's own block vocabulary (same family as the
 * `[██░]` progress bars): pending circle-o, skipped minus, complete check, and
 * the current task dot-circle in accent teal (Nerd Font glyphs); row text is
 * pastel amber. */
function taskMarker(node: DashboardTaskNode): { symbol: string; color: RenderColor } {
	if (node.isCurrent) return { symbol: "", color: "accent" };
	if (node.status === "complete") return { symbol: "", color: "success" };
	if (node.status === "skipped") return { symbol: "", color: "muted" };
	return { symbol: "", color: "mdHeading" };
}

export function renderTaskRow(theme: Theme, node: DashboardTaskNode, indent: number, available: number): string {
	const marker = taskMarker(node);
	const indentText = "  ".repeat(indent);
	const prefix = `${indentText}${marker.symbol} ${node.id}  `;
	const contractMark = node.verificationContract ? dim(theme, " ") : "";
	const titleBudget = Math.max(4, available - visibleWidth(prefix) - visibleWidth(contractMark));
	const title = fit(node.title, titleBudget);
	const markerText = theme.fg(marker.color, marker.symbol);
	// Colour-coded: the id shares the marker color (amber pending, green
	// complete, gray skipped, teal current); titles stay amber, the current
	// task is fully accent.
	const idText = node.isCurrent ? accent(theme, node.id) : theme.fg(marker.color, node.id);
	const titleText = node.isCurrent ? accent(theme, title) : amber(theme, title);
	return `${indentText}${markerText} ${idText}  ${titleText}${contractMark}`;
}

/**
 * Compact task-list rows (§9.2, §9.6): top-level tasks shown in a window over
 * the plan-ordered list with colored markers and truncated titles, an aligned
 * id column, and `↑ N more` / `… +N more` indicator rows so the widget height
 * stays bounded. The window is a viewport (offset + rows) derived from the
 * shared model — the default (anchored) offset is computed by the caller when
 * no explicit offset is given.
 */
export function renderCompactTaskRows(theme: Theme, nodes: DashboardTaskNode[], viewport: TaskListViewport, available: number): string[] {
	const rows: string[] = [];
	if (viewport.hiddenAbove > 0) {
		rows.push(muted(theme, `↑ ${viewport.hiddenAbove} more task${viewport.hiddenAbove === 1 ? "" : "s"}`));
	}
	const shown = nodes.slice(viewport.offset, viewport.offset + viewport.rows);
	const idWidth = shown.length === 0 ? 0 : Math.min(10, Math.max(...shown.map((node) => node.id.length)));
	for (const node of shown) {
		const marker = taskMarker(node);
		const contractMark = node.verificationContract ? dim(theme, " ") : "";
		// §9.3 compact subtask marker: direct-child done/total for tasks that
		// have subtasks, muted so it stays annotation — the current-task bar
		// below carries the visual weight.
		const subtaskMark = node.totalSubtasks > 0 ? muted(theme, `  ${node.completedSubtasks}/${node.totalSubtasks}`) : "";
		const id = node.id.padEnd(idWidth);
		const prefix = `${marker.symbol} ${id}  `;
		const titleBudget = Math.max(4, available - visibleWidth(prefix) - visibleWidth(contractMark) - visibleWidth(subtaskMark));
		const title = fit(node.title, titleBudget);
		const markerText = theme.fg(marker.color, marker.symbol);
		// Colour-coded: id shares the marker color; titles amber; current accent.
		const idText = node.isCurrent ? accent(theme, id) : theme.fg(marker.color, id);
		const body = node.isCurrent ? accent(theme, title) : amber(theme, title);
		rows.push(`${markerText} ${idText}  ${body}${contractMark}${subtaskMark}`);
	}
	if (viewport.hiddenBelow > 0) {
		rows.push(muted(theme, `… +${viewport.hiddenBelow} more task${viewport.hiddenBelow === 1 ? "" : "s"}`));
	}
	return rows;
}

// ── activity rows ───────────────────────────────────────────────────────────

export function activityMarker(item: GoalActivityItem): { symbol: string; color: RenderColor } {
	if (item.marker === "done") return { symbol: "", color: "success" };
	if (item.marker === "current") return { symbol: "", color: "accent" };
	if (item.marker === "skipped") return { symbol: "", color: "mdHeading" };
	return { symbol: "", color: "muted" };
}
/** Wrap long contract/evidence text safely at the inner width (§11.1). */
export function wrappedBlock(theme: Theme, width: number, label: string, text: string): string[] {
	const inner = width - BOX_PADDING;
	const prefix = label ? `${label}: ` : "";
	const indent = " ".repeat(visibleWidth(prefix));
	const wrapped = wrapTextWithAnsi(text.replace(/\s+/g, " ").trim(), Math.max(8, inner - visibleWidth(prefix)));
	const lines: string[] = [];
	for (const [index, segment] of wrapped.entries()) {
		const content = index === 0 ? `${prefix}${segment}` : `${indent}${segment}`;
		lines.push(boxLine(theme, width, muted(theme, content)));
	}
	return lines;
}
