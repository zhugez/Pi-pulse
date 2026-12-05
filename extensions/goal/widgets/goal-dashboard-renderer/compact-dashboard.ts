import { DEFAULT_GOAL_KEYBINDINGS, type GoalDashboardKeybindings, formatGoalKeybinding } from "../../goal-settings.ts";
import { type GoalDashboardModel, anchoredScrollOffset, compactTaskViewportRows, deriveTaskListViewport, formatBudget } from "../goal-dashboard-model.ts";
import { type GoalKeybinding, bindingKeys } from "../../goal-controls.ts";
import { type RenderColor, accent, boxFooter, boxHeader, boxLine, boxSectionRule, dim, fit, frame, layoutMode, muted, progressBar, specFor, statusLine, success } from "./box-chrome.ts";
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
	const safeWidth = Math.max(10, width);
	const mode = layoutMode(safeWidth);
	const spec = specFor(mode);
	const inner = safeWidth - 2;
	const lines: string[] = [];

	lines.push(boxHeader(theme, safeWidth, `${accent(theme, "goal")} ${frame(theme, `─ ${model.title}`)}`));

	// Status line.
	if (model.status.code === "complete") {
		lines.push(boxLine(theme, safeWidth, `${success(theme, "")} ${success(theme, "All required work is complete.")}`));
	} else {
		lines.push(boxLine(theme, safeWidth, model.idlePacing ? fit(model.idlePacing, inner) : statusLine(theme, model)));
	}

	for (const row of model.scheduling ?? []) if (row !== model.idlePacing) lines.push(boxLine(theme, safeWidth, muted(theme, fit(row, inner))));

	// Budget (when configured): fuel gauge + amount, amber until the budget is
	// exhausted, then soft red.
	if (model.budget) {
		const fuel = model.budget.used >= model.budget.total ? "error" : "mdHeading";
		lines.push(boxLine(theme, safeWidth, `${muted(theme, "Budget")} ${theme.fg(fuel as RenderColor, formatBudget(model.budget.used, model.budget.total))}`));
	}

	// §auditor-toggle: the focused goal's independent-auditor status is the
	// bottom-right border dot (green on / muted gray off, see the footer
	// below); wide/medium footers right-align a note next to it explaining
	// that Ctrl+Shift+A turns the auditor on and off.

	// §9.1 compact task counts + progress bars live in the Tasks header row
	// (below); the standalone progress lines were removed in favor of it.

	// §9.2/§9.6 compact task list: a window over the top-level tasks, anchored
	// by default so the most recently completed tasks are visible; when the
	// list overflows the window, the footer advertises Ctrl+Shift+↑↓ to scroll
	// it. The current task's subtask progress lives in the header segment, and
	// per-row subtask markers show which tasks have subtasks.
	const topLevel = model.taskTree.filter((node) => node.depth === 0);
	const compactRows = compactTaskViewportRows(safeWidth);
	const listOverflows = topLevel.length > compactRows;
	if (topLevel.length > 0) {
		const offset = opts.scrollOffset ?? anchoredScrollOffset(topLevel, compactRows);
		const viewport = deriveTaskListViewport(topLevel.length, compactRows, offset);
		// §9.1/§9.3 header row: counts first (`check N done · M open`, skipped
		// counts as done), compact task progress bar, then the current task's
		// subtask progress bar beside it (` · Sub done/total `, wide/medium;
		// narrow drops the word `Sub` so the full counts fit at 50 cols;
		// minimal omits the segment — counts + task bar alone cannot share 38
		// inner columns with a second bar). All muted: the header stays one
		// frame-tone block. The standalone compact progress lines were removed
		// in favor of this row.
		const headerLabel = model.taskProgress
			? `Tasks · ${model.taskProgress.completed} done · ${model.taskProgress.total - model.taskProgress.completed} open`
			: "Tasks";
		let headerRight = model.taskProgress ? progressBar(theme, model.taskProgress.percentage, spec.headerBarWidth) : "";
		if (model.currentTask && model.currentTask.totalSubtasks > 0 && mode !== "minimal") {
			const subBar = progressBar(theme, model.currentTask.subtaskPercentage, spec.subtaskBarWidth);
			const subWord = mode === "narrow" ? "" : "Sub ";
			headerRight += `${muted(theme, ` · ${subWord}`)}${muted(theme, `${model.currentTask.completedSubtasks}/${model.currentTask.totalSubtasks}`)} ${subBar}`;
		}
		lines.push(boxSectionRule(theme, safeWidth, headerLabel, headerRight));
		for (const row of renderCompactTaskRows(theme, topLevel, viewport, inner)) {
			lines.push(boxLine(theme, safeWidth, row));
		}
	}

	// §9.4: all top-level tasks done and no current task → "All tasks complete".
	if (!model.currentTask && model.taskProgress && model.taskProgress.completed === model.taskProgress.total && model.status.code !== "complete") {
		lines.push(boxLine(theme, safeWidth, `${muted(theme, "Current")}  ${accent(theme, "All tasks complete")}`));
	}

	// Current task (persisted focus or inferred first pending).
	if (model.currentTask) {
		if (mode === "minimal") {
			lines.push(boxLine(theme, safeWidth, `${accent(theme, "")} ${accent(theme, fit(model.currentTask.title, inner - 3))}`));
		} else {
			const titleBudget = inner - visibleWidth(`Current  ${model.currentTask.id} · `);
			lines.push(boxLine(theme, safeWidth, `${muted(theme, "Current")}  ${accent(theme, model.currentTask.id)} · ${accent(theme, fit(model.currentTask.title, titleBudget))}`));
		}
	}

	// Current-task subtask progress moved into the Tasks header row (§9.3);
	// the standalone compact Subtasks progress line was removed. (The
	// expanded dashboard's Current-task block still shows it.)

	// Goal-level verification (§11.1): truncated first line in compact.
	if (model.goalVerificationContract && mode !== "minimal") {
		lines.push(boxLine(theme, safeWidth, `${muted(theme, "Verify")}   ${fit(model.goalVerificationContract.replace(/\s+/g, " "), inner - 9)}`));
	}

	// Blocked details (§4.5).
	if (model.status.code === "blocked") {
		if (model.status.reason) lines.push(boxLine(theme, safeWidth, `${theme.fg("error", "Blocker")}  ${muted(theme, fit(model.status.reason, inner - 10))}`));
		if (spec.showPauseAction && model.status.suggestedAction) lines.push(boxLine(theme, safeWidth, `${muted(theme, "Action")}   ${fit(model.status.suggestedAction, inner - 9)}`));
	}

	// Paused details (§4.4).
	if (model.status.code === "paused" && model.status.reason) {
		lines.push(boxLine(theme, safeWidth, `${muted(theme, "Reason")}   ${fit(model.status.reason, inner - 9)}`));
	}

	// File path (§4.1 example shows the active file).
	if (spec.showPath && model.filePath) {
		lines.push(boxLine(theme, safeWidth, `${dim(theme, `File     ${model.filePath}`)}`));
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
	// focused goal's independent auditor is on, muted gray when off. In
	// wide/medium a right-aligned note (same frame tone as the hint) explains
	// that Ctrl+Shift+A turns the auditor on and off; narrow/minimal keep
	// just the dot. The boxFooter right slot pushes both to the right edge,
	// so the chord and its note are right-aligned by construction.
	const auditorDot = model.auditorEnabled ? success(theme, "") : muted(theme, "");
	const auditorKey = opts.auditorKey ?? "ctrl+shift+a";
	const right =
		(mode === "wide" || mode === "medium") && bindingKeys(auditorKey).length
			? `${frame(theme, `${formatGoalKeybinding(auditorKey)}: toggle auditor`)} ${auditorDot}`
			: auditorDot;
	lines.push(boxFooter(theme, safeWidth, footerHint, right));
	return lines;
}
