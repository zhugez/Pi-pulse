import { DEFAULT_GOAL_KEYBINDINGS, type GoalDashboardKeybindings, formatGoalKeybinding } from "../../goal-settings.ts";
import type { GoalActivityItem } from "../../goal-activity.ts";
import { type GoalDashboardModel, anchoredScrollOffset, deriveTaskListViewport } from "../goal-dashboard-model.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { accent, boxFooter, boxHeader, boxLine, boxSectionRule, budgetLine, dim, fit, goalTitle, layoutMode, muted, progressBar, specFor, statusLine } from "./box-chrome.ts";
import { activityMarker, renderTaskRow, wrappedBlock } from "./task-rows.ts";
import { bindingKeys } from "../../goal-controls.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import { BOX_PADDING } from "../../../shared/ui/index.ts";

// ── EXPANDED DASHBOARD (§4.2) ───────────────────────────────────────────────

/**
 * The full dashboard: goal header, status, usage, progress, a window over the
 * task tree, current-task details with contract/evidence, verification, and
 * recent activity. Replaces the separate task overlay. The task-tree window
 * defaults to the whole tree; pass `rows` (and optionally `scrollOffset`) to
 * bound the panel for interactive scrolling — the default offset anchors to
 * the most recently completed task.
 */
export function renderExpandedDashboard(
	model: GoalDashboardModel,
	theme: Theme,
	width: number,
	opts: { scrollOffset?: number; rows?: number; keybindings?: GoalDashboardKeybindings } = {},
): string[] {
	const mode = layoutMode(width);
	const spec = specFor(mode);
	const inner = width - BOX_PADDING;
	const lines: string[] = [];

	lines.push(boxHeader(theme, width, goalTitle(theme, model)));

	lines.push(boxLine(theme, width, statusLine(theme, model)));
	for (const row of model.scheduling ?? []) lines.push(boxLine(theme, width, muted(theme, fit(row, inner))));

	if (spec.showPath && model.filePath) {
		lines.push(boxLine(theme, width, dim(theme, `File: ${model.filePath}`)));
	}
	if (model.budget) {
		lines.push(boxLine(theme, width, budgetLine(theme, model.budget, spec.headerBarWidth)));
	}

	// Progress section (§4.2).
	if (model.taskProgress) {
		lines.push(boxSectionRule(theme, width, "Progress"));
		const bar = progressBar(theme, model.taskProgress.percentage, Math.max(10, spec.barWidth + 8));
		lines.push(boxLine(theme, width, `${bar} ${muted(theme, `${model.taskProgress.completed}/${model.taskProgress.total} tasks · ${model.taskProgress.percentage}%`)}`));
	}

	// Tasks section: a window over the recursive tree (§9.2, §9.6). With no
	// explicit rows the whole tree is shown (backward compatible); with a row
	// budget the panel stays bounded and ↑/↓ keys move the window.
	if (model.taskTree.length > 0) {
		lines.push(boxSectionRule(theme, width, "Tasks"));
		const totalRows = model.taskTree.length;
		const rows = opts.rows ?? totalRows;
		const offset = opts.scrollOffset ?? anchoredScrollOffset(model.taskTree, rows);
		const viewport = deriveTaskListViewport(totalRows, rows, offset);
		if (viewport.hiddenAbove > 0) {
			lines.push(boxLine(theme, width, dim(theme, `↑ ${viewport.hiddenAbove} more task${viewport.hiddenAbove === 1 ? "" : "s"}`)));
		}
		for (const node of model.taskTree.slice(viewport.offset, viewport.offset + viewport.rows)) {
			const indent = Math.min(node.depth, 6);
			lines.push(boxLine(theme, width, renderTaskRow(theme, node, indent, inner)));
		}
		if (viewport.hiddenBelow > 0) {
			lines.push(boxLine(theme, width, dim(theme, `… +${viewport.hiddenBelow} more task${viewport.hiddenBelow === 1 ? "" : "s"}`)));
		}
	}

	// Current-task section (§4.2).
	if (model.currentTask) {
		lines.push(...renderCurrentTaskBlock(model, theme, width, spec.barWidth));
	}

	// Goal-level verification section (§11.1).
	if (model.goalVerificationContract) {
		lines.push(boxSectionRule(theme, width, "Verification"));
		lines.push(...wrappedBlock(theme, width, "", model.goalVerificationContract));
	}

	// Recent activity section (§12).
	if (model.recentActivity.length > 0) {
		lines.push(...renderActivityBlock(model.recentActivity, theme, width));
	}

	const closeKeys = [opts.keybindings?.collapse ?? "escape", opts.keybindings?.toggleExpand ?? DEFAULT_GOAL_KEYBINDINGS.dashboard.toggleExpand].flatMap(bindingKeys);
	lines.push(boxFooter(theme, width, closeKeys.length ? `${closeKeys.map(formatGoalKeybinding).join("/")}: collapse` : ""));
	return lines;
}

/**
 * The current-task detail block (§4.2): title, subtask progress, contract,
 * evidence, and the inferred-focus note. Shared by the expanded dashboard and
 * the standard /goal-status output (§13.3).
 */
export function renderCurrentTaskBlock(
	model: GoalDashboardModel,
	theme: Theme,
	width: number,
	barWidth = 16,
): string[] {
	const inner = width - BOX_PADDING;
	const lines: string[] = [];
	lines.push(boxSectionRule(theme, width, "Current task"));
	lines.push(boxLine(theme, width, `${accent(theme, model.currentTask!.id)} · ${fit(model.currentTask!.title, inner - visibleWidth(`${model.currentTask!.id} · `))}`));
	if (model.currentTask!.totalSubtasks > 0) {
		const bar = progressBar(theme, model.currentTask!.subtaskPercentage, Math.max(8, barWidth));
		lines.push(boxLine(theme, width, `${muted(theme, "Subtasks")} ${bar} ${model.currentTask!.completedSubtasks}/${model.currentTask!.totalSubtasks} · ${model.currentTask!.subtaskPercentage}%`));
	}
	if (model.currentTask!.verificationContract) {
		lines.push(...wrappedBlock(theme, width, "Contract", model.currentTask!.verificationContract));
	}
	if (model.currentTask!.evidence) {
		lines.push(...wrappedBlock(theme, width, "Evidence", model.currentTask!.evidence));
	}
	if (model.currentTask!.inferred) {
		lines.push(boxLine(theme, width, dim(theme, "Inferred from the first pending task — no persisted current task.")));
	}
	return lines;
}

/** The recent-activity block (§12), shared by the expanded dashboard and /goal-status. */
export function renderActivityBlock(items: GoalActivityItem[], theme: Theme, width: number): string[] {
	const inner = width - BOX_PADDING;
	const lines: string[] = [];
	lines.push(boxSectionRule(theme, width, "Recent activity"));
	for (const item of items) {
		const marker = activityMarker(item);
		const text = fit(item.text, inner - 2);
		lines.push(boxLine(theme, width, `${theme.fg(marker.color, marker.symbol)} ${text}`));
	}
	return lines;
}
