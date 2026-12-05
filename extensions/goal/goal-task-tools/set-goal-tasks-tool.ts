import { type FlatTaskInput, convertFlatTasks, countTasks, mergeTasksWithExisting } from "./flat-tasks.ts";
import { type GoalTask, currentTaskIdIsPending, nowIso } from "../goal-record.ts";
import { SET_GOAL_TASKS_TOOL_NAME } from "../goal-tool-names.ts";
import { type TaskConfirmationResult, showTaskConfirmation } from "../goal-task-confirmation.ts";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { goalDetails, renderGoalResult, taskMark } from "../goal-format.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { statusLabel, truncateText } from "../goal-core.ts";

export function registerSetGoalTasksTool(core: import("../goal-state.ts").GoalCore): void {
	const { pi } = core;

	// ── set_goal_tasks: flat parent-linked structural task-tree tool ───────────
pi.registerTool(defineTool({
	name: SET_GOAL_TASKS_TOOL_NAME,
	label: "Set Goal Tasks",
	description: "Set or restructure the task tree with user confirmation. Matching IDs retain progress; removed IDs are deleted. Confirmation stops the turn; continuation follows.",
	promptSnippet: "Set the goal task tree with confirmation.",
	promptGuidelines: ["Use tasks only for useful milestones. Restructure an existing tree only when the user asks or requirements structurally change. Input is a flat parent-linked tree, at most 50 tasks, within configured depth. lightweight_subtasks is valid only on parents."],
	parameters: Type.Object({
		tasks: Type.Array(Type.Object({
			id: Type.String({ description: "Short stable slug e.g. 'task-1'" }),
			title: Type.String({ description: "Human-readable task title" }),
			parent_id: Type.Optional(Type.String({ description: "Parent id; omit for roots." })),
			verification_contract: Type.Optional(Type.String({ description: "Required completion evidence." })),
			lightweight_subtasks: Type.Optional(Type.Boolean({ description: "Children do not gate parent completion." })),
		}), { description: "Flat parent-linked task list" }),
		block_completion: Type.Optional(Type.Boolean({ description: "Require all tasks resolved; default false." })),
		change_summary: Type.Optional(Type.String({ description: "Optional summary of the task list change" })),
	}, { additionalProperties: false }),
	executionMode: "sequential",
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		core.reconcileFocusedGoalFromDisk(ctx);
		if (!core.state.goal) {
			return {
				content: [{ type: "text", text: "No goal is set; set_goal_tasks requires a focused active or paused goal." }],
				details: goalDetails(core.state.goal),
			};
		}
		if (loadGoalSettings(ctx.cwd).disableTasks) {
			return {
				content: [{ type: "text", text: "set_goal_tasks is disabled by settings (disableTasks: true)." }],
				details: goalDetails(core.state.goal),
			};
		}
		if (core.state.goal.status !== "active" && core.state.goal.status !== "paused") {
			return {
				content: [{ type: "text", text: `set_goal_tasks applies to an active or paused goal; this goal is ${statusLabel(core.state.goal)}.` }],
				details: goalDetails(core.state.goal),
			};
		}
		const settings = loadGoalSettings(ctx.cwd);
		const converted = convertFlatTasks(params.tasks as FlatTaskInput[], { maxSubtaskDepth: settings.subtaskDepth });
		if (!converted.ok) {
			return {
				content: [{ type: "text", text: converted.message }],
				details: goalDetails(core.state.goal),
			};
		}
		const blockCompletion = params.block_completion === true;
		const now = nowIso();

		// Render the proposed STRUCTURAL tree for the confirmation dialog.
		// Progress merge happens inside GoalService.apply against the
		// disk-refreshed clone.
		function renderTaskLines(tasks: GoalTask[], indent = 0): string[] {
			const prefix = "  ".repeat(indent);
			const lines: string[] = [];
			for (const t of tasks) {
				const marker = taskMark(t.status);
				const lw = t.lightweightSubtasks ? " (lightweight)" : "";
				lines.push(`${prefix}${marker} ${t.id}: ${t.title}${lw}`);
				if (t.subtasks && t.subtasks.length > 0) {
					lines.push(...renderTaskLines(t.subtasks, indent + 1));
				}
			}
			return lines;
		}
		const taskLines = renderTaskLines(converted.tasks);
		const gateLabel = blockCompletion ? " (blockCompletion enabled)" : "";
		const proposalText = [`Proposed task list${gateLabel}:`, "", ...taskLines].join("\n");
		const taskListFocus = core.focusedOperationToken(core.state.goal.id);
		// Task-only confirmation: the complete result is the user's decision.
		// No auditor toggle and no goal-state mutation happen here.
		core.enterGoalModal();
		let dialogResult: TaskConfirmationResult;
		try {
			dialogResult = await showTaskConfirmation(ctx, proposalText);
		} finally {
			core.exitGoalModal();
		}
		if (!core.isFocusedOperationCurrent(taskListFocus)) {
			return core.focusedOperationCancelledResult("Task list proposal", taskListFocus);
		}
		if (dialogResult.decision !== "confirm") {
			return {
				content: [{ type: "text", text: "Task list kept unchanged." }],
				details: goalDetails(core.state.goal),
			};
		}
		const applyResult = core.goalService.apply(ctx, {
			reconcile: false,
			focusToken: taskListFocus,
			refreshFromDisk: true,
			// Merge the confirmed structural input against the disk-refreshed
			// clone so a concurrent external edit is preserved unless the
			// requested operation changes the same task.
			mutate: (g) => {
				const merged = mergeTasksWithExisting(g.taskList?.tasks, converted.tasks);
				// §7.5: preserve currentTaskId only when the same id remains pending;
				// otherwise clear it. Dashboard state recomputes on the next render.
				const currentTaskId =
					g.currentTaskId && currentTaskIdIsPending(merged, g.currentTaskId) ? g.currentTaskId : undefined;
				return { ...g, currentTaskId, taskList: { tasks: merged, blockCompletion, proposedAt: now }, updatedAt: now };
			},
			ledger: (written) => [{
				type: "task_list_set",
				goalId: written.id,
				taskCount: countTasks(written.taskList?.tasks),
				blockCompletion,
				at: written.updatedAt,
			}],
		});
		if (!applyResult.ok) {
			// A stale writer receives a typed conflict carrying the current
			// revision; whole-tree replacement is authoritative and must not
			// silently merge unknown new structure (follow-up Stage 4).
			return {
				content: [{ type: "text", text: `Task list not applied: ${applyResult.message ?? "the state mutation was rejected"}. Review the current goal and re-propose the task list.` }],
				details: goalDetails(core.state.goal),
			};
		}
		core.runtime.markTurnStopped(core.state.goal.id);
		core.updateUI(ctx);
		const confirmedCount = countTasks(core.state.goal.taskList?.tasks);
		return {
			content: [{ type: "text", text: `Task list set and confirmed. ${confirmedCount} task${confirmedCount === 1 ? "" : "s"}.${gateLabel}` }],
			details: goalDetails(core.state.goal),
			terminate: true,
		};
	},
	renderCall(args, theme) {
		const summary = args?.change_summary ? truncateText(args.change_summary, 80) : `${args?.tasks?.length ?? 0} tasks`;
		return new Text(theme.fg("toolTitle", "set_goal_tasks ") + theme.fg("muted", summary), 0, 0);
	},
	renderResult(result, _options, theme) {
		return renderGoalResult(result, _options, theme);
	},
}));
}
