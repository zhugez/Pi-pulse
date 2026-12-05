/**
 * Shared dashboard view model (plan §6) — the single source of truth for the
 * persistent compact dashboard, the expanded dashboard, `/goal-status`, audit
 * transitions, golden tests, and documentation examples.
 *
 * Pure data derivation only: this module must never import TUI rendering
 * components. Width-safe truncation, borders, and color belong to the
 * renderer; everything factual here is derived from persisted goal state and
 * the durable ledger.
 */

import { type DashboardCurrentTask, type TaskProgress, deriveCurrentTask, deriveGoalStatus, deriveTopLevelTaskProgress, flattenTaskTree, percentageOf } from "./goal-dashboard-model/task-derivation.ts";
import type { DashboardTaskNode, GoalDashboardModel, GoalDashboardModelOptions } from "./goal-dashboard-model/dashboard-types.ts";
import { deriveGoalActivity } from "../goal-activity.ts";
import type { GoalRecord } from "../goal-record.ts";
import { displayObjectiveTitle, formatDuration } from "../goal-core.ts";
import { formatCompactTokens } from "./goal-dashboard-model/dashboard-format.ts";
import { schedulerSummaryParts } from "../goal-scheduler-state.ts";
import { taskIndex } from "../goal-task-index.ts";
export type { DashboardStatusCode, DashboardTaskNode, GoalDashboardModel, GoalDashboardModelOptions } from "./goal-dashboard-model/dashboard-types.ts";
export { deriveCurrentTask, deriveCurrentTaskSubtaskProgress, deriveGoalStatus, deriveTopLevelTaskProgress, flattenTaskTree } from "./goal-dashboard-model/task-derivation.ts";
export type { CurrentTaskSubtaskProgress, DashboardCurrentTask, DashboardGoalStatus, TaskProgress } from "./goal-dashboard-model/task-derivation.ts";
export { anchoredScrollOffset, clampScrollOffset, compactTaskViewportRows, deriveTaskListViewport, expandedTaskViewportRows, latestCompletedNodeIndex, maxScrollOffset, taskViewportPageSize } from "./goal-dashboard-model/task-viewport.ts";
export type { TaskListViewport } from "./goal-dashboard-model/task-viewport.ts";
export { formatAuditElapsed, formatBudget, formatCompactTokens, formatDashboardDuration } from "./goal-dashboard-model/dashboard-format.ts";

// ---------------------------------------------------------------------------
// Activity (re-exported from the durable-ledger mapping, §12)
// ---------------------------------------------------------------------------

export { deriveGoalActivity };
export type { GoalActivityItem, GoalActivityKind } from "../goal-activity.ts";

// ---------------------------------------------------------------------------
// Whole-model derivation
// ---------------------------------------------------------------------------

const presentationCache = new WeakMap<object, Map<string, {taskProgress: TaskProgress | undefined; taskTree: DashboardTaskNode[]; currentTask: DashboardCurrentTask | undefined; taskTitles: Map<string, string>}>>();
function taskPresentation(goal: GoalRecord, disabled: boolean) {
 const index = taskIndex(disabled ? [] : goal.taskList?.tasks);
 let entries = presentationCache.get(index);
 if (!entries) { entries = new Map(); presentationCache.set(index, entries); }
 const key = `${disabled}:${goal.currentTaskId ?? ""}`;
 const hit = entries.get(key);
 if (hit) return hit;
 const taskProgress = disabled ? undefined : deriveTopLevelTaskProgress(goal);
 const tree = disabled ? [] : flattenTaskTree(index.tasks);
 const currentTask = disabled ? undefined : deriveCurrentTask(goal, tree);
 const taskTree = tree.map(n => n.id === currentTask?.id ? {...n, isCurrent: true} : n);
 const value = {taskProgress, taskTree, currentTask, taskTitles: new Map(taskTree.map(n => [n.id, n.title]))};
 if (entries.size >= 64) entries.delete(entries.keys().next().value!);
 entries.set(key, value);
 return value;
}

/**
 * Derive the unified dashboard model for one goal. Returns null when there is
 * no goal record; surfaces that need the "no goal / focus required" panel
 * (plan §4.3) render that from their own context with `otherOpenGoals`.
 */
export function deriveGoalDashboardModel(
	goal: GoalRecord | null,
	options: GoalDashboardModelOptions,
): GoalDashboardModel | null {
	if (!goal) return null;
	const { focused, otherOpenGoals, ledgerEvents = [], activityLimit, tasksDisabled = false } = options;

	const status = deriveGoalStatus(goal);
	if (goal.status === "active" && goal.scheduler?.phase === "interrupted") { status.code = "idle"; status.label = "Waiting for you"; status.footerLabel = "waiting for you"; }
	if (goal.status === "active" && goal.scheduler?.phase === "waiting") { status.code = "idle"; status.label = "Waiting"; status.footerLabel = "waiting"; }
	// §9.5: with tasks disabled, omit task sections entirely (status,
	// verification, usage, path, and focus remain).
 const {taskProgress, taskTree, currentTask, taskTitles} = taskPresentation(goal, tasksDisabled);

	const budget =
		goal.tokenBudget !== undefined
			? {
					used: goal.usage.tokensUsed,
					total: goal.tokenBudget,
					percentage: percentageOf(goal.usage.tokensUsed, goal.tokenBudget),
					remaining: Math.max(0, goal.tokenBudget - goal.usage.tokensUsed),
				}
			: undefined;

	const recentActivity = deriveGoalActivity(ledgerEvents, goal.id, { taskTitles, limit: activityLimit });

	// Footer-status usage bits (goal-core footerStatus parity): compact
	// duration + compact token count, e.g. `49h49m36s 19M`. The status line
	// renders them inside brackets; empty when the goal has no usage yet.
	const footerUsageBits: string[] = [];
	if (goal.usage.activeSeconds > 0) footerUsageBits.push(formatDuration(goal.usage.activeSeconds));
	if (goal.usage.tokensUsed > 0) footerUsageBits.push(formatCompactTokens(goal.usage.tokensUsed));

	const scheduling = schedulerSummaryParts(goal.scheduler, options.maxAutonomousRuns, options.showAutonomousRuns !== false, options.idleContinuationBackoff === true, options.commands);
	return {
		scheduling: [scheduling.runs, ...scheduling.instructions.split("\n")].filter(Boolean),
		idlePacing: scheduling.idlePacing,
		goalId: goal.id,
		title: displayObjectiveTitle(goal.objective),
		status,
		focused,
		auditorEnabled: goal.skipAuditor !== true,
		filePath: goal.activePath ?? goal.archivedPath,
		usage: {
			activeSeconds: goal.usage.activeSeconds,
			tokens: goal.usage.tokensUsed,
			footerBits: footerUsageBits.join(" "),
		},
		budget,
		taskProgress,
		taskTree,
		currentTask,
		goalVerificationContract: goal.verificationContract,
		otherOpenGoals,
		recentActivity,
	};
}
