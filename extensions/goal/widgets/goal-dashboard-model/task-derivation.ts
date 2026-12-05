import type { DashboardStatusCode, DashboardTaskNode } from "./dashboard-types.ts";
import type { GoalRecord, GoalTask } from "../../goal-record.ts";
import { statusLabel } from "../../goal-core.ts";
import { taskIndex } from "../../goal-task-index.ts";

// ---------------------------------------------------------------------------
// Status derivation
// ---------------------------------------------------------------------------

export interface DashboardGoalStatus {
	code: DashboardStatusCode;
	label: string;
	/** Footer-status label (goal-core statusLabel: running / paused (agent) /
	 * blocked / budget limited / active / complete, with sisyphus prefix) — the
	 * widget status line shows the same terminology as the pi footer. */
	footerLabel: string;
	reason?: string;
	suggestedAction?: string;
}

/**
 * Map the persisted lifecycle status to a display code. Labels are explicit
 * words so the dashboard stays understandable without status symbols (§5.2).
 */
export function deriveGoalStatus(goal: GoalRecord): DashboardGoalStatus {
	switch (goal.status) {
		case "active":
			return goal.autoContinue
				? { code: "running", label: "In progress", footerLabel: statusLabel(goal) }
				: { code: "idle", label: "Idle", footerLabel: statusLabel(goal) };
		case "paused": {
			const who = goal.stopReason === "agent" ? " (agent)" : goal.stopReason === "user" ? " (user)" : "";
			const status: DashboardGoalStatus = { code: "paused", label: `Paused${who}`, footerLabel: statusLabel(goal) };
			if (goal.pauseReason) status.reason = goal.pauseReason;
			if (goal.pauseSuggestedAction) status.suggestedAction = goal.pauseSuggestedAction;
			return status;
		}
		case "blocked": {
			const status: DashboardGoalStatus = { code: "blocked", label: "Blocked", footerLabel: statusLabel(goal) };
			if (goal.pauseReason) status.reason = goal.pauseReason;
			if (goal.pauseSuggestedAction) status.suggestedAction = goal.pauseSuggestedAction;
			return status;
		}
		case "budget_limited":
			return { code: "budget_limited", label: "Budget limited", footerLabel: statusLabel(goal) };
		case "complete":
			return { code: "complete", label: "Complete", footerLabel: statusLabel(goal) };
	}
}

// ---------------------------------------------------------------------------
// Task progress (plan §9)
// ---------------------------------------------------------------------------

export interface TaskProgress {
	completed: number;
	total: number;
	percentage: number;
}

/**
 * Overall progress across TOP-LEVEL tasks only (§9.1): a top-level task
 * counts as done when it is complete or skipped, keeping the main percentage
 * aligned with major milestones.
 */
export function deriveTopLevelTaskProgress(goal: GoalRecord): TaskProgress | undefined {
	const tasks = goal.taskList?.tasks;
	if (!tasks || tasks.length === 0) return undefined;
	const completed = tasks.filter((t) => t.status === "complete" || t.status === "skipped").length;
	return { completed, total: tasks.length, percentage: percentageOf(completed, tasks.length) };
}

export function percentageOf(done: number, total: number): number {
	if (total <= 0) return 0;
	return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}

// ---------------------------------------------------------------------------
// Task tree (plan §9.2)
// ---------------------------------------------------------------------------

/**
 * Flatten the recursive task tree into display rows. `currentTaskId` marks
 * the current node; pass the EFFECTIVE current id (persisted, or inferred)
 * so the tree and the current-task block always agree.
 */
export function flattenTaskTree(tasks: readonly GoalTask[] | undefined, currentTaskId?: string): DashboardTaskNode[] {
 const index = taskIndex(tasks);
 return index.ordered.map(({task: t, depth}) => ({
  id: t.id, title: t.title, status: t.status, depth, isCurrent: t.id === currentTaskId,
  verificationContract: t.verificationContract, evidence: t.evidence, completedAt: t.completedAt,
  totalSubtasks: t.subtasks?.length ?? 0,
  completedSubtasks: t.subtasks?.filter(c => c.status === "complete" || c.status === "skipped").length ?? 0,
 }));
}

// ---------------------------------------------------------------------------
// Current task (plan §7.2, §9.3)
// ---------------------------------------------------------------------------

export interface CurrentTaskSubtaskProgress {
	completedSubtasks: number;
	totalSubtasks: number;
	subtaskPercentage: number;
}

/**
 * Subtask progress for the current task (§9.3 preferred rule): for a parent
 * task, direct-child completion; for a leaf task, all-zero so the renderer
 * can omit the ratio rather than show something confusing.
 */
export function deriveCurrentTaskSubtaskProgress(current: { id: string }, tasks: readonly GoalTask[]): CurrentTaskSubtaskProgress {
	const parent = findTask(tasks, current.id);
	const children = parent?.subtasks;
	if (!children || children.length === 0) {
		return { completedSubtasks: 0, totalSubtasks: 0, subtaskPercentage: 0 };
	}
	const completed = children.filter((c) => c.status === "complete" || c.status === "skipped").length;
	return {
		completedSubtasks: completed,
		totalSubtasks: children.length,
		subtaskPercentage: percentageOf(completed, children.length),
	};
}

export interface DashboardCurrentTask extends CurrentTaskSubtaskProgress {
	id: string;
	title: string;
	depth: number;
	verificationContract?: string;
	evidence?: string;
	inferred?: boolean;
}

/**
 * Resolve the current task: the persisted currentTaskId when it references an
 * existing pending task; otherwise (missing, invalid, or removed) fall back
 * to the first pending task in tree order, marked `inferred` so the fallback
 * is never persisted (§7.4). `currentTaskId` may point at any tree node —
 * top-level task or subtask (§7.2).
 */
export function deriveCurrentTask(goal: GoalRecord, nodes: DashboardTaskNode[]): DashboardCurrentTask | undefined {
	const tasks = goal.taskList?.tasks;
	if (!tasks || tasks.length === 0 || nodes.length === 0) return undefined;
	let node: DashboardTaskNode | undefined;
	if (goal.currentTaskId) {
		node = nodes.find((n) => n.id === goal.currentTaskId && n.status === "pending");
	}
	const inferred = node === undefined;
	if (inferred) node = nodes.find((n) => n.status === "pending");
	if (!node) return undefined;
	const subtaskProgress = deriveCurrentTaskSubtaskProgress(node, tasks);
	return {
		id: node.id,
		title: node.title,
		depth: node.depth,
		...subtaskProgress,
		verificationContract: node.verificationContract,
		evidence: node.evidence,
		...(inferred ? { inferred: true } : {}),
	};
}


function findTask(tasks: readonly GoalTask[], id: string): GoalTask | undefined {
	for (const t of tasks) {
		if (t.id === id) return t;
		if (t.subtasks && t.subtasks.length > 0) {
			const found = findTask(t.subtasks, id);
			if (found) return found;
		}
	}
	return undefined;
}
