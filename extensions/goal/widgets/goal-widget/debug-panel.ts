import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateText } from "../../goal-core.ts";
import type { GoalRecord } from "../../goal-record.ts";
import { deriveGoalDashboardModel } from "../goal-dashboard-model.ts";
import type { GoalWidgetRecord } from "./widget-render.ts";

/** Render debug info panel when debug mode is active */
export function renderGoalDebugPanel(t: Theme, goal: GoalWidgetRecord | null, width: number): string[] {
	const lines: string[] = [];
	const safeWidth = Math.max(20, width);

	// Divider
	lines.push(t.fg("dim", "─".repeat(safeWidth)));
	lines.push(t.fg("warning", "[DEBUG MODE]"));
	lines.push("");

	if (goal) {
		lines.push(t.fg("dim", `  id: ${goal.id}`));
		lines.push(t.fg("dim", `  status: ${goal.status}`));
		lines.push(t.fg("dim", `  objective: ${truncateText(goal.objective, 80)}`));
		lines.push(t.fg("dim", `  sisyphus: ${goal.sisyphus}`));
		lines.push(t.fg("dim", `  autoContinue: ${goal.autoContinue}`));
		lines.push(t.fg("dim", `  tokens: ${goal.usage.tokensUsed}`));
		lines.push(t.fg("dim", `  activeSeconds: ${goal.usage.activeSeconds}`));
		lines.push(t.fg("dim", `  createdAt: ${goal.createdAt}`));
		lines.push(t.fg("dim", `  updatedAt: ${goal.updatedAt}`));
		if (goal.pauseReason) lines.push(t.fg("dim", `  pauseReason: ${goal.pauseReason}`));
		if (goal.pauseSuggestedAction) lines.push(t.fg("dim", `  pauseSuggestedAction: ${goal.pauseSuggestedAction}`));
		if (goal.stopReason) lines.push(t.fg("dim", `  stopReason: ${goal.stopReason}`));
		if (goal.activePath) lines.push(t.fg("dim", `  activePath: ${goal.activePath}`));
		if (goal.archivedPath) lines.push(t.fg("dim", `  archivedPath: ${goal.archivedPath}`));
		if (goal.verificationContract) lines.push(t.fg("dim", `  vContract: ${truncateText(goal.verificationContract, 60)}`));

		// Task tree summary (from the shared dashboard model).
		const model = deriveGoalDashboardModel(goal as GoalRecord | null, { focused: true, otherOpenGoals: 0 });
		if (model?.taskProgress) {
			lines.push(t.fg("dim", `  tasks: ${model.taskProgress.completed}/${model.taskProgress.total}`));
		}
		if (model?.currentTask) {
			lines.push(t.fg("dim", `  next: ${model.currentTask.id} (${truncateText(model.currentTask.title, 40)})`));
		}
	} else {
		lines.push(t.fg("dim", "  (no goal)"));
	}

	lines.push("");
	lines.push(t.fg("dim", "── Debug keybindings ──"));
	lines.push(t.fg("dim", "  Ctrl+Shift+X  Toggle debug mode"));
	lines.push(t.fg("dim", "  Ctrl+Shift+N  Create test goal"));
	lines.push(t.fg("dim", "  Ctrl+Shift+T  Inject sample tasks"));
	lines.push(t.fg("dim", "  Ctrl+Shift+R  Mock audit animation"));
	lines.push(t.fg("dim", "  Ctrl+Shift+O  Open proposal dialog"));

	return lines;
}
