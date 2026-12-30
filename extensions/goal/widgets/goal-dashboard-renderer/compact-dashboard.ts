import { DEFAULT_GOAL_KEYBINDINGS, type GoalDashboardKeybindings, formatGoalKeybinding } from "../../goal-settings.ts";
import { type GoalDashboardModel, anchoredScrollOffset, compactTaskViewportRows, deriveTaskListViewport } from "../goal-dashboard-model.ts";
import { type GoalKeybinding, bindingKeys } from "../../goal-controls.ts";
import { accent, boxFooter, boxHeader, boxLine, boxSectionRule, budgetLine, dim, fit, goalTitle, layoutMode, muted, progressBar, specFor, statusLine, success } from "./box-chrome.ts";
import { BADGE_PADDING, BOX_PADDING, EDGE_PADDING } from "../../../shared/ui/index.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { renderCompactTaskRows } from "./task-rows.ts";
import { visibleWidth } from "@earendil-works/pi-tui";

// ── COMPACT DASHBOARD (§4.1) ────────────────────────────────────────────────

/**
 * Persistent summary above the editor while a goal is focused. Visually rich
 * but compact; the footer hints at the expansion shortcut.
 */
export function renderCompactDashboard(
	model: GoalDashboardModel,
	theme: Theme,
	width: number,
	opts: { footerHint?: string; scrollOffset?: number; keybindings?: GoalDashboardKeybindings; auditorKey?: GoalKeybinding } = {},
): string[] {
	const mode = layoutMode(width);
	const spec = specFor(mode);
	const inner = width - BOX_PADDING;
	const lines: string[] = [];

	lines.push(boxHeader(theme, width, goalTitle(theme, model)));

	// Status line.
	if (model.status.code === "complete") {
		lines.push(boxLine(theme, width, `${success(theme, "")} ${success(theme, "All required work is complete.")}`));
	} else {
		lines.push(boxLine(theme, width, model.idlePacing ? fit(model.idlePacing, inner) : statusLine(theme, model)));
	}

	for (const row of model.scheduling ?? []) if (row !== model.idlePacing) lines.push(boxLine(theme, width, muted(theme, fit(row, inner))));

	if (model.budget) lines.push(boxLine(theme, width, budgetLine(theme, model.budget, spec.headerBarWidth)));

	// §auditor-toggle: the focused goal's independent-auditor status is the
	// bottom-right border dot (see the footer below).

	// §9.1 compact task counts + progress bars live in the Tasks header row
	// (below); the standalone progress lines were removed in favor of it.

	// §9.2/§9.6 compact task list: a window over the top-level tasks, anchored
	// by default so the most recently completed tasks are visible; when the
	// list overflows the window, the footer advertises Ctrl+Shift+↑↓ to scroll
	// it. The current task's subtask progress lives in the header segment, and
	// per-row subtask markers show which tasks have subtasks.
	const topLevel = model.taskTree.filter((node) => node.depth === 0);
	const compactRows = compactTaskViewportRows(width);
	const listOverflows = topLevel.length > compactRows;
	if (topLevel.length > 0) {
		const offset = opts.scrollOffset ?? anchoredScrollOffset(topLevel, compactRows);
		const viewport = deriveTaskListViewport(topLevel.length, compactRows, offset);
		// §9.1/§9.3 header row: counts first (skipped counts as done), then a
		// badge with the task progress bar and the current task's subtask bar
		// (` · Sub done/total `, wide/medium; narrow drops the word `Sub`;
		// minimal omits the segment, which has no room beside the counts).
		const headerLabel = model.taskProgress
			? `Tasks · ${model.taskProgress.completed}/${model.taskProgress.total} done`
			: "Tasks";
		let headerRight = model.taskProgress ? progressBar(theme, model.taskProgress.percentage, spec.headerBarWidth) : "";
		if (model.currentTask && model.currentTask.totalSubtasks > 0 && mode !== "minimal") {
			const subBar = progressBar(theme, model.currentTask.subtaskPercentage, spec.subtaskBarWidth);
			const subWord = mode === "narrow" ? "" : "Sub ";
			headerRight += `${muted(theme, ` · ${subWord}`)}${muted(theme, `${model.currentTask.completedSubtasks}/${model.currentTask.totalSubtasks}`)} ${subBar}`;
		}
		lines.push(boxSectionRule(theme, width, headerLabel, headerRight));
		for (const row of renderCompactTaskRows(theme, topLevel, viewport, inner)) {
			lines.push(boxLine(theme, width, row));
		}
	}

	// §9.4: all top-level tasks done and no current task → "All tasks complete".
	if (!model.currentTask && model.taskProgress && model.taskProgress.completed === model.taskProgress.total && model.status.code !== "complete") {
		lines.push(boxLine(theme, width, `${muted(theme, "Current")}  ${accent(theme, "All tasks complete")}`));
	}

	// Current task (persisted focus or inferred first pending).
	if (model.currentTask) {
		if (mode === "minimal") {
			lines.push(boxLine(theme, width, `${accent(theme, "")} ${accent(theme, fit(model.currentTask.title, inner - 2))}`));
		} else {
			const titleBudget = inner - visibleWidth(`Current  ${model.currentTask.id} · `);
			lines.push(boxLine(theme, width, `${muted(theme, "Current")}  ${accent(theme, model.currentTask.id)} · ${accent(theme, fit(model.currentTask.title, titleBudget))}`));
		}
	}

	// Current-task subtask progress moved into the Tasks header row (§9.3);
	// the standalone compact Subtasks progress line was removed. (The
	// expanded dashboard's Current-task block still shows it.)

	// Goal-level verification (§11.1): truncated first line in compact.
	if (model.goalVerificationContract && mode !== "minimal") {
		lines.push(boxLine(theme, width, `${muted(theme, "Verify")}   ${fit(model.goalVerificationContract.replace(/\s+/g, " "), inner - 9)}`));
	}

	// Blocked details (§4.5).
	if (model.status.code === "blocked") {
		if (model.status.reason) lines.push(boxLine(theme, width, `${theme.fg("error", "Blocker")}  ${muted(theme, fit(model.status.reason, inner - 10))}`));
		if (spec.showPauseAction && model.status.suggestedAction) lines.push(boxLine(theme, width, `${muted(theme, "Action")}   ${fit(model.status.suggestedAction, inner - 9)}`));
	}

	// Paused details (§4.4).
	if (model.status.code === "paused" && model.status.reason) {
		lines.push(boxLine(theme, width, `${muted(theme, "Reason")}   ${fit(model.status.reason, inner - 9)}`));
	}

	// File path (§4.1 example shows the active file).
	if (spec.showPath && model.filePath) {
		lines.push(boxLine(theme, width, `${dim(theme, `File     ${model.filePath}`)}`));
	}

	const keybindings = opts.keybindings ?? DEFAULT_GOAL_KEYBINDINGS.dashboard;
	const toggleShortcut = formatGoalKeybinding(keybindings.toggleExpand);
	const scrollShortcut = `${formatGoalKeybinding(keybindings.scrollUp)}/${formatGoalKeybinding(keybindings.scrollDown)}`;
	const usesDefaultScrollKeys = keybindings.scrollUp === DEFAULT_GOAL_KEYBINDINGS.dashboard.scrollUp && keybindings.scrollDown === DEFAULT_GOAL_KEYBINDINGS.dashboard.scrollDown;
	const scrollHint = usesDefaultScrollKeys
		? mode === "minimal" ? "↑↓" : "Ctrl+Shift+↑↓"
		: scrollShortcut;
	const expandHint = !bindingKeys(keybindings.toggleExpand).length ? "" : mode === "wide" || mode === "medium"
		? `${toggleShortcut}: expand tasks`
		: `${toggleShortcut}: expand`;
	const footerHint = opts.footerHint
		?? (listOverflows
			? mode === "wide" || mode === "medium"
				? `${toggleShortcut}: expand · ${scrollHint}: scroll`
				: `${scrollHint}: scroll`
			: expandHint);
	// The auditor dot sits at the bottom-right of the border: green when the
	// focused goal's independent auditor is on, muted gray when off. Wide and
	// medium footers name its toggle key too, when that leaves the hint whole.
	const auditorDot = model.auditorEnabled ? success(theme, "") : muted(theme, "");
	const auditorKey = opts.auditorKey ?? "ctrl+shift+a";
	const auditorNote = `${dim(theme, `${formatGoalKeybinding(auditorKey)}: toggle auditor`)} ${auditorDot}`;
	const showNote = (mode === "wide" || mode === "medium")
		&& bindingKeys(auditorKey).length > 0
		&& visibleWidth(footerHint) + visibleWidth(auditorNote) + BADGE_PADDING + EDGE_PADDING <= width;
	lines.push(boxFooter(theme, width, footerHint, showNote ? auditorNote : auditorDot));
	return lines;
}
