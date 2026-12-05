import type { GoalCore } from "../goal-state.ts";
import { type GoalDetailSection, goalDetailPage } from "../goal-detail.ts";
import type { GoalRecord, GoalTask } from "../goal-record.ts";
import { StringEnum } from "../../shared/string-enum.ts";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { buildGoalHistoryBlock, buildGoalTaskDetailBlock, goalDetails, renderGoalResult } from "../goal-format.ts";
import { buildTaskSummary, sisyphusStepProgress } from "../goal-policy.ts";
import { buildUnfocusedOpenGoalsSummary, otherOpenGoalCount } from "../goal-pool.ts";
import { commandHint } from "../goal-controls.ts";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { formatDuration, formatTokenValue, statusLabel, truncateText } from "../goal-core.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { modelBudgetLine } from "../goal-accounting.ts";
import { promptProfile } from "../prompts/goal-prompts.ts";
import { readGoalLedger } from "../goal-ledger.ts";
import { schedulerSummary } from "../goal-scheduler-state.ts";
import { taskIndex } from "../goal-task-index.ts";

/** Current + first-pending (excluding current) task pointers for concise get_goal. */
function conciseTaskPointers(goal: GoalRecord): { findCurrentTask?: GoalTask; firstPendingTask?: GoalTask } {
	if (!goal.taskList) return {};
	const index = taskIndex(goal.taskList.tasks);
	const firstPendingTask = index.pending.find(task => task.id !== goal.currentTaskId);
	const findCurrentTask = goal.currentTaskId ? index.byId.get(goal.currentTaskId) : undefined;
	return { findCurrentTask, firstPendingTask };
}
export function registerGetGoalTool(core: GoalCore): void {
	const { pi } = core;

pi.registerTool(defineTool({
	name: "get_goal",
	label: "Get Goal",
	description: "Read focused goal state. Default: compact summary. Retrieve full objective/contracts, tasks, or history in 4000-character pages with section and cursor. verbose preserves full legacy output.",
	promptSnippet: "Inspect goal state or retrieve omitted requirements.",
	promptGuidelines: [],
	parameters: Type.Object({
  section: Type.Optional(StringEnum(["summary", "objective", "tasks", "history"] as const)),
  task_id: Type.Optional(Type.String({description: "With section=tasks, retrieve one task."})),
  cursor: Type.Optional(Type.String({maxLength: 256, description: "Next page; repeat section/task."})),
		verbose: Type.Optional(Type.Boolean({ description: "Full detail mode." })),
		include_history: Type.Optional(Type.Boolean()),
	}, { additionalProperties: false }),
	async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
		core.reconcileFocusedGoalFromDisk(ctx);
		if (core.state.goal) core.syncGoalPromptFromDisk(ctx);
		const view = core.goalForDisplay() ?? core.state.goal;
		const params = (_params ?? {}) as { verbose?: boolean; include_history?: boolean; section?: "summary" | GoalDetailSection; task_id?: string; cursor?: string };
		const taskId = params.task_id?.trim() || undefined;
		// PR E profile: legacy-v1 keeps pre-optimization verbose-by-default output;
		// compact-v2 (default) returns a concise state line set because the full
		// policy already lives in the injected active-goal system block.
		const verbose = promptProfile() === "legacy-v1" || params.verbose === true;
		const includeHistory = params.include_history === true || verbose;
		const otherCount = otherOpenGoalCount(core.goalsById, core.focusedGoalId);
		if (!view) {
			const text = otherOpenGoalCount(core.goalsById, null) > 0
				? `${buildUnfocusedOpenGoalsSummary(otherOpenGoalCount(core.goalsById, null))}\n\nCall create_goal with the objective to create and focus a new goal, or ask the user to run ${commandHint("goal-focus", core.loadedCommands)} to choose an open goal.`
				: "No goal is set in this session. Call create_goal with the objective when the user explicitly asks to start a persistent goal.";
			return {
				content: [{ type: "text", text }],
				details: goalDetails(view),
			};
		}
  if (params.section && params.section !== "summary") {
   if (!["objective", "tasks", "history"].includes(params.section)) return {content: [{type: "text", text: "Unknown goal section."}], details: goalDetails(view)};
   const history = params.section === "history" ? readGoalLedger(ctx) : undefined;
   const page = goalDetailPage(view, {section: params.section, task_id: taskId, cursor: params.cursor}, history?.events, history?.revision);
   return {content: [{type: "text", text: page.text}], details: {...goalDetails(view), ...(page.ok ? {page: {content: page.content, nextCursor: page.nextCursor, totalChars: page.totalChars}} : {})}};
  }
  if (params.cursor || taskId) return {content: [{type: "text", text: "Use section=objective, tasks, or history for detail retrieval; task_id requires tasks."}], details: goalDetails(view)};
		if (verbose && !params.section) {
			const lines: string[] = [`Goal ${view.id}: ${statusLabel(view)}, ${view.sisyphus ? "sisyphus" : "regular"}`, schedulerSummary(view.scheduler, loadGoalSettings(ctx.cwd).maxAutonomousRuns, loadGoalSettings(ctx.cwd).showAutonomousRuns, loadGoalSettings(ctx.cwd).idleContinuationBackoff === true, core.loadedCommands)];
			lines.push(`Objective: ${view.objective}`, "");
			lines.push(`Status: ${statusLabel(view)}`);
			lines.push(`Mode: ${view.sisyphus ? "sisyphus" : "regular"}`);
			if (view.sisyphus) {
				// E6: sisyphus ordered-step progress.
				const steps = sisyphusStepProgress(view);
				if (steps) lines.push(`At step: ${steps.current} of ${steps.total}`);
			}
			const usageBits: string[] = [];
			if (view.usage.activeSeconds > 0) usageBits.push(formatDuration(view.usage.activeSeconds));
			if (view.usage.tokensUsed > 0) usageBits.push(formatTokenValue(view.usage.tokensUsed));
			lines.push(`Cumulative goal usage (not context occupancy): ${usageBits.length > 0 ? usageBits.join(" · ") : "none"}`);
			const budget = modelBudgetLine(view);
			if (budget) lines.push(`Budget: ${budget}`);
			if (view.taskList) {
				lines.push(`Tasks: ${buildTaskSummary(view.taskList)}`);
				// F1: task-detail block mirroring the widget.
				const detail = buildGoalTaskDetailBlock(view);
				if (detail) lines.push("", detail);
			}
			if (view.verificationContract?.trim()) lines.push(`Verification contract: ${view.verificationContract.trim()}`);
			if (view.status === "paused" || view.status === "blocked") {
				if (view.pauseReason) lines.push(`Blocker: ${view.pauseReason}`);
				if (view.pauseSuggestedAction) lines.push(`Suggested action: ${view.pauseSuggestedAction}`);
			}
			if (view.activePath) lines.push(`Path: ${view.activePath}`);
			if (view.archivedPath) lines.push(`Archive: ${view.archivedPath}`);
			if (otherCount > 0) lines.push(`Other open goals: ${otherCount} (user can run ${commandHint("goal-list", core.loadedCommands)} or ${commandHint("goal-focus", core.loadedCommands)})`);
			lines.push("");
			lines.push("Lifecycle: call update_goal({status: \"complete\"}) only when every requirement is satisfied — the independent auditor verifies from actual evidence. Call update_goal({status: \"blocked\"}) only after the same blocker recurs on three consecutive goal turns. User commands handle pause/resume/clear/focus.");
			// E1: goal history (last audit verdict + recent lifecycle events).
			if (includeHistory) {
				const history = buildGoalHistoryBlock(view, readGoalLedger(ctx).events);
				if (history) lines.push("", history);
			}
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: goalDetails(view),
			};
		}

		// Compact state read; full requirements remain available through detail pages.
		const lines: string[] = [`Goal ${view.id}: ${statusLabel(view)}, ${view.sisyphus ? "sisyphus" : "regular"}`, schedulerSummary(view.scheduler, loadGoalSettings(ctx.cwd).maxAutonomousRuns, loadGoalSettings(ctx.cwd).showAutonomousRuns, loadGoalSettings(ctx.cwd).idleContinuationBackoff === true, core.loadedCommands)];
		lines.push(`Objective: ${truncateText(view.objective, 180)}${view.objective.length > 180 ? " (full: get_goal section=objective)" : ""}`);
		if (view.taskList) {
			const { findCurrentTask, firstPendingTask } = conciseTaskPointers(view);
			if (findCurrentTask) {
				const contract = findCurrentTask.verificationContract ? ` — contract: ${truncateText(findCurrentTask.verificationContract, 240)}` : "";
				lines.push(`Current task: ${findCurrentTask.id} — ${truncateText(findCurrentTask.title, 180)}${contract}`);
			}
			if (firstPendingTask) {
				lines.push(`Next pending: ${firstPendingTask.id} — ${truncateText(firstPendingTask.title, 180)}`);
			}
			lines.push(`Tasks: ${buildTaskSummary(view.taskList)}`);
		} else if (view.currentTaskId) {
			lines.push(`Current task: ${view.currentTaskId}`);
		}
		const budget = modelBudgetLine(view);
		if (budget) lines.push(`Budget: ${budget}`);
		if ((view.status === "paused" || view.status === "blocked") && view.pauseReason) {
			lines.push(`Blocker: ${view.pauseReason}`);
		}
  if (params.include_history) {
   const history = buildGoalHistoryBlock(view, readGoalLedger(ctx).events);
   if (history) lines.push(history);
  }
		return {
			content: [{ type: "text", text: lines.join("\n") }],
			details: goalDetails(view),
		};
	},
	renderCall(_args, theme) {
		return new Text(theme.fg("toolTitle", "get_goal"), 0, 0);
	},
	renderResult(result, _options, theme) {
		return renderGoalResult(result, _options, theme);
	},
}));
}
