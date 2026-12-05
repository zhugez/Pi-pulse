import type { GoalPolicyRecordLike, PolicyValidation } from "../goal-policy.ts";
import type { GoalTask } from "../goal-record.ts";

/**
 * Count the maximum nesting depth of a task's subtask tree.
 * Root level = 0. Returns the deepest nesting depth found.
 */
export function measureSubtaskDepth(task: GoalTask): number {
	if (!task.subtasks || task.subtasks.length === 0) return 0;
	let maxChild = 0;
	for (const child of task.subtasks) {
		const childDepth = measureSubtaskDepth(child);
		if (childDepth > maxChild) maxChild = childDepth;
	}
	return maxChild + 1;
}

/**
 * Validate that a task's subtask tree does not exceed the configured max depth.
 * maxDepth is the subtaskDepth setting (default 1) — how many levels of nesting are allowed.
 * Returns the first violation found, or undefined if valid.
 */
export function findSubtaskDepthViolation(tasks: GoalTask[], maxDepth: number): string | undefined {
	for (const task of tasks) {
		const depth = measureSubtaskDepth(task);
		if (depth > maxDepth) {
			return `Task "${task.id}" has subtask nesting depth ${depth}, exceeding the configured maximum of ${maxDepth}`;
		}
		if (task.subtasks) {
			const childViolation = findSubtaskDepthViolation(task.subtasks, maxDepth);
			if (childViolation) return childViolation;
		}
	}
	return undefined;
}

function checkDuplicateTaskIds(tasks: GoalTask[], ids: Set<string>): string | undefined {
	for (const t of tasks) {
		const id = t.id.trim();
		if (!id) return "All tasks must have a non-empty id.";
		if (ids.has(id)) return `Duplicate task id: "${id}".`;
		ids.add(id);
		if (t.subtasks) {
			const childErr = checkDuplicateTaskIds(t.subtasks, ids);
			if (childErr) return childErr;
		}
	}
	return undefined;
}

export function validateTaskListProposal(args: {
	goal: GoalPolicyRecordLike | null;
	tasks: GoalTask[];
	maxSubtaskDepth?: number;
}): PolicyValidation {
	if (!args.goal) return { ok: false, message: "No goal is set." };
	if (args.tasks.length > 50) return { ok: false, message: "Task list cannot exceed 50 tasks." };
	const ids = new Set<string>();
	for (const t of args.tasks) {
		if (!t.id.trim()) return { ok: false, message: "All tasks must have a non-empty id." };
		if (!t.title.trim()) return { ok: false, message: `Task "${t.id}" must have a non-empty title.` };
		if (ids.has(t.id)) return { ok: false, message: `Duplicate task id: "${t.id}".` };
		ids.add(t.id);
		// Recursively check subtask ids against the same global set
		if (t.subtasks && t.subtasks.length > 0) {
			const childErr = checkDuplicateTaskIds(t.subtasks, ids);
			if (childErr) return { ok: false, message: childErr };
		}
	}
	// Check subtask depth limit
	const maxDepth = args.maxSubtaskDepth ?? 1;
	const depthViolation = findSubtaskDepthViolation(args.tasks, maxDepth);
	if (depthViolation) return { ok: false, message: depthViolation };
	return { ok: true };
}

/**
 * Recursively find a task by ID in a task tree.
 */
export function findTaskInTree(tasks: GoalTask[], taskId: string): GoalTask | undefined {
	for (const t of tasks) {
		if (t.id === taskId) return t;
		if (t.subtasks) {
			const found = findTaskInTree(t.subtasks, taskId);
			if (found) return found;
		}
	}
	return undefined;
}

/**
 * Recursively update a task by ID in a task tree using an updater function.
 */
export function updateTaskInTree(tasks: GoalTask[], taskId: string, updater: (task: GoalTask) => GoalTask): GoalTask[] {
	let next: GoalTask[] | undefined;
	for (let i = 0; i < tasks.length; i++) {
		const task = tasks[i]!;
		let updated = task;
		if (task.id === taskId) updated = updater(task);
		else if (task.subtasks) {
			const subtasks = updateTaskInTree(task.subtasks, taskId, updater);
			if (subtasks !== task.subtasks) updated = {...task, subtasks};
		}
		if (updated !== task) { next ??= tasks.slice(); next[i] = updated; }
	}
	return next ?? tasks;
}

/**
 * Check if all subtasks of a task are complete (for full subtasks only).
 * Returns undefined when all are complete/skipped, or an error message.
 */
export function checkSubtasksComplete(task: GoalTask): string | undefined {
	if (!task.subtasks || task.subtasks.length === 0 || task.lightweightSubtasks) return undefined;
	for (const child of task.subtasks) {
		if (child.status === "pending") {
			return `Task "${task.id}" has pending subtask "${child.id}". Complete or skip all subtasks first.`;
		}
		// Check recursively
		const childCheck = checkSubtasksComplete(child);
		if (childCheck) return childCheck;
	}
	return undefined;
}

/**
 * Recursively skip all subtasks of a task.
 * Returns a set of all skipped task IDs.
 */
export function skipAllSubtasks(task: GoalTask, now: string, reason: string): GoalTask {
	if (!task.subtasks || task.subtasks.length === 0) return task;
	return {
		...task,
		subtasks: task.subtasks.map((child) => {
			if (child.status === "complete") return child;
			const skipped = {
				...child,
				status: "skipped" as const,
				skippedAt: now,
				skipReason: reason,
			};
			return skipAllSubtasks(skipped, now, reason);
		}),
	};
}
