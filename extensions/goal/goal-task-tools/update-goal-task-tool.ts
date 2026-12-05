import { type ExtensionContext, defineTool } from "@earendil-works/pi-coding-agent";
import { type GoalTask, nowIso } from "../goal-record.ts";
import type { GoalTaskUpdateSpec } from "../goal-service.ts";
import { StringEnum } from "../../shared/string-enum.ts";
import { type TaskProgressInput, normalizeTaskProgress } from "../goal-tool-inputs.ts";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { UPDATE_GOAL_TASK_TOOL_NAME } from "../goal-tool-names.ts";
import { buildTaskSummary, checkSubtasksComplete, findTaskInTree, skipAllSubtasks } from "../goal-policy.ts";
import { goalDetails, renderGoalResult } from "../goal-format.ts";
import { loadGoalSettings } from "../goal-settings.ts";

function progressSpec(input: TaskProgressInput, core: import("../goal-state.ts").GoalCore, ctx: ExtensionContext): GoalTaskUpdateSpec {
 const settings = loadGoalSettings(ctx.cwd);
 const now = nowIso();
 const evidence = input.evidence?.trim().slice(0, 200) || undefined;
 const reason = input.reason?.trim();
 return {
  taskId: input.task_id, focusToken: core.focusedOperationToken(core.state.goal!.id),
  ...(input.status === "start" ? {setCurrentTaskId: input.task_id} : {}),
  validate: task => {
   if (input.status === "start" && task.status !== "pending") return {ok: false, message: `Task "${task.id}" is ${task.status}; only pending tasks can be started.`};
   if (input.status !== "start" && task.status === "complete") return {ok: false, message: `Task "${task.id}" is already complete and cannot be reopened.`};
   if (input.status === "complete") {
    if (task.status === "skipped") return {ok: false, message: `Task "${task.id}" was already skipped.`};
    if (!settings.disableContracts && task.verificationContract && !evidence) return {ok: false, message: `Task "${task.id}" has a verification contract; provide evidence to complete it.`};
    const gate = checkSubtasksComplete(task);
    if (gate) return {ok: false, message: gate};
   }
   if (input.status === "skipped" && !reason) return {ok: false, message: "status=skipped requires a non-empty reason."};
   if (input.status === "pending" && task.status !== "skipped") return {ok: false, message: "Only skipped tasks can be reopened with status=pending."};
   return {ok: true};
  },
  update: task => {
   if (input.status === "start") return task;
   if (input.status === "complete") return {...task, status: "complete", completedAt: now, evidence};
   if (input.status === "skipped") {
    const next: GoalTask = {...task, status: "skipped", skippedAt: now, skipReason: reason};
    return task.subtasks?.length && !task.lightweightSubtasks ? skipAllSubtasks(next, now, reason!) : next;
   }
   const {skippedAt, skipReason, ...rest} = task;
   return {...rest, status: "pending"};
  },
  ledger: written => {
   const base = {goalId: written.id, taskId: input.task_id, at: written.updatedAt};
   if (input.status === "start") return [{...base, type: "task_started"}];
   if (input.status === "complete") return [{...base, type: "task_complete", evidence}];
   if (input.status === "skipped") return [{...base, type: "task_skipped", reason: reason!}];
   return [{...base, type: "task_reopened"}];
  },
 };
}

export function registerUpdateGoalTaskTool(core: import("../goal-state.ts").GoalCore): void {
	const { pi } = core;

// ── update_goal_task: discriminated per-task status tool ───────────────────
pi.registerTool(defineTool({
	name: UPDATE_GOAL_TASK_TOOL_NAME,
	label: "Update Goal Task",
	description: "Update task progress without stopping the turn. Use ordered updates for an atomic batch, or task_id/status for one task. An invalid update rejects the whole batch.",
	promptSnippet: "Start, complete, skip, or reopen tasks; batch related progress.",
	promptGuidelines: ["start requires pending and sets current task. complete requires evidence for contracted tasks and completed/skipped non-lightweight children. skipped requires a reason and explicit user direction or a hard contradiction; never skip to avoid work. pending reopens skipped tasks only; completed tasks are immutable. Completing/skipping the current task clears focus."],
	parameters: Type.Object({
		task_id: Type.Optional(Type.String({ description: "Single-task form; with updates, any non-empty root fields must repeat one batch entry." })),
		status: Type.Optional(StringEnum(["start", "complete", "skipped", "pending", ""] as const)),
 updates: Type.Optional(Type.Array(Type.Object({task_id: Type.String(), status: StringEnum(["start", "complete", "skipped", "pending"] as const), evidence: Type.Optional(Type.String()), reason: Type.Optional(Type.String())}, {additionalProperties: false}), {maxItems: 100, description: "Ordered atomic batch. An empty array is allowed only with valid single-task fields."})),
		evidence: Type.Optional(Type.String({ description: "Completion evidence; max 200 chars." })),
		reason: Type.Optional(Type.String({ description: "Required for skipped." })),
	}, { additionalProperties: false }),
	executionMode: "sequential",
	async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
  const fail = (text: string) => ({content: [{type: "text" as const, text}], details: goalDetails(core.state.goal)});
  const normalized = normalizeTaskProgress(rawParams);
  if (!normalized.ok) return fail(normalized.message);
  if (normalized.batch) {
   const updates = normalized.updates;
   core.reconcileFocusedGoalFromDisk(ctx);
   if (loadGoalSettings(ctx.cwd).disableTasks) return fail("update_goal_task is disabled by settings (disableTasks: true).");
   if (!core.state.goal) return fail("No goal is focused.");
   if (core.state.goal.status !== "active") return fail(`update_goal_task applies only to an active goal (current status: ${core.state.goal.status}).`);
   const result = core.goalService.updateTasks(ctx, updates.map(u => progressSpec(u, core, ctx)));
   if (!result.ok) return fail(result.message);
   core.updateUI(ctx);
   return fail(`${updates.map(u => `${u.task_id} ${u.status}`).join("; ")}. ${buildTaskSummary(result.goal.taskList!)}.`);
  }
  const params = normalized.updates[0]!;
		core.reconcileFocusedGoalFromDisk(ctx);
		if (loadGoalSettings(ctx.cwd).disableTasks) {
			return {
				content: [{ type: "text", text: "update_goal_task is disabled by settings (disableTasks: true)." }],
				details: goalDetails(core.state.goal),
			};
		}
		// update_goal_task applies only to an active goal with an existing task
		// list; invalid lifecycle calls return a state-aware failure.
		if (!core.state.goal) {
			return { content: [{ type: "text", text: "No goal is focused." }], details: goalDetails(core.state.goal) };
		}
		if (core.state.goal.status !== "active") {
			return {
				content: [{ type: "text", text: `update_goal_task applies only to an active goal (current status: ${core.state.goal.status}).` }],
				details: goalDetails(core.state.goal),
			};
		}
		if (!core.state.goal.taskList) {
			return { content: [{ type: "text", text: "The goal has no task list." }], details: goalDetails(core.state.goal) };
		}
		const settings = loadGoalSettings(ctx.cwd);
		const now = nowIso();
		const taskFocus = core.focusedOperationToken(core.state.goal.id);

		if (params.status === "start") {
			const result = core.goalService.updateTask(ctx, {
				focusToken: taskFocus,
				taskId: params.task_id,
				validate: (task) => {
					if (task.status !== "pending") {
						return { ok: false, message: `Task "${params.task_id}" is ${task.status}; only pending tasks can be started.` };
					}
					return { ok: true };
				},
				update: (task) => task,
				// §8.1: set explicit execution focus; a later start replaces it, and
				// completing/skipping this task clears it.
				setCurrentTaskId: params.task_id,
				ledger: (written) => [{
					type: "task_started",
					goalId: written.id,
					taskId: params.task_id,
					at: written.updatedAt,
				}],
			});
			if (!result.ok) {
				return { content: [{ type: "text", text: result.message }], details: goalDetails(core.state.goal) };
			}
			core.updateUI(ctx);
			// §8.1: surface the task contract so the next continuation prompt and
			// the dashboard can show what starting this task requires.
			const started = findTaskInTree(core.state.goal.taskList?.tasks ?? [], params.task_id);
			const contract = started?.verificationContract ? ` Contract: ${started.verificationContract}` : "";
			return {
				content: [{ type: "text", text: `Started ${params.task_id}${contract}. ${buildTaskSummary(core.state.goal.taskList!)}.` }],
				details: goalDetails(core.state.goal),
			};
		}

		if (params.status === "complete") {
			const evidence = params.evidence?.trim().slice(0, 200) || undefined;
			const result = core.goalService.updateTask(ctx, {
				focusToken: taskFocus,
				taskId: params.task_id,
				validate: (task) => {
					if (task.status === "complete") return { ok: false, message: `Task "${params.task_id}" is already complete.` };
					if (task.status === "skipped") return { ok: false, message: `Task "${params.task_id}" was already skipped.` };
					if (!settings.disableContracts && task.verificationContract && !evidence) {
						return { ok: false, message: `Task "${params.task_id}" has a verification contract; provide evidence to complete it.` };
					}
					const subtaskGate = checkSubtasksComplete(task);
					if (subtaskGate) return { ok: false, message: subtaskGate };
					return { ok: true };
				},
				update: (task) => ({ ...task, status: "complete" as const, completedAt: now, evidence }),
				ledger: (written) => [{
					type: "task_complete",
					goalId: written.id,
					taskId: params.task_id,
					evidence,
					at: written.updatedAt,
				}],
			});
			if (!result.ok) {
				return { content: [{ type: "text", text: result.message }], details: goalDetails(core.state.goal) };
			}
			core.updateUI(ctx);
			return {
				content: [{ type: "text", text: `${params.task_id} complete. ${buildTaskSummary(core.state.goal.taskList!)}.` }],
				details: goalDetails(core.state.goal),
			};
		}

		if (params.status === "skipped") {
			const reason = params.reason?.trim();
			if (!reason) {
				return {
					content: [{ type: "text", text: "update_goal_task(status=skipped) requires a non-empty reason." }],
					details: goalDetails(core.state.goal),
				};
			}
			const result = core.goalService.updateTask(ctx, {
				focusToken: taskFocus,
				taskId: params.task_id,
				validate: (task) => {
					if (task.status === "complete") return { ok: false, message: `Task "${params.task_id}" is already complete.` };
					return { ok: true };
				},
				update: (task) => {
					const base = { ...task, status: "skipped" as const, skippedAt: now, skipReason: reason };
					if (task.subtasks && task.subtasks.length > 0 && !task.lightweightSubtasks) {
						return skipAllSubtasks(base, now, reason);
					}
					return base;
				},
				ledger: (written) => [{
					type: "task_skipped",
					goalId: written.id,
					taskId: params.task_id,
					reason,
					at: written.updatedAt,
				}],
			});
			if (!result.ok) {
				return { content: [{ type: "text", text: result.message }], details: goalDetails(core.state.goal) };
			}
			core.updateUI(ctx);
			return {
				content: [{ type: "text", text: `${params.task_id} skipped. ${buildTaskSummary(core.state.goal.taskList!)}.` }],
				details: goalDetails(core.state.goal),
			};
		}

		// status === "pending": reopen a skipped task; completed tasks are immutable.
		const result = core.goalService.updateTask(ctx, {
			focusToken: taskFocus,
			taskId: params.task_id,
			validate: (task) => {
				if (task.status === "complete") {
					return { ok: false, message: `Task "${params.task_id}" is complete and cannot be reopened through update_goal_task.` };
				}
				if (task.status !== "skipped") {
					return { ok: false, message: `Task "${params.task_id}" is not skipped; only skipped tasks can be reopened with status=pending.` };
				}
				return { ok: true };
			},
			update: (task) => {
				const { skippedAt, skipReason, ...rest } = task;
				return { ...rest, status: "pending" as const };
			},
			ledger: (written) => [{
				type: "task_reopened",
				goalId: written.id,
				taskId: params.task_id,
				at: written.updatedAt,
			}],
		});
		if (!result.ok) {
			return { content: [{ type: "text", text: result.message }], details: goalDetails(core.state.goal) };
		}
		core.updateUI(ctx);
		return {
			content: [{ type: "text", text: `${params.task_id} reopened. ${buildTaskSummary(core.state.goal.taskList!)}.` }],
			details: goalDetails(core.state.goal),
		};
	},
	renderCall(args, theme) {
		const summary = args?.updates?.length ? `${args.updates.length} updates` : `${args?.task_id ?? ""} ${args?.status ?? ""}`;
		return new Text(theme.fg("toolTitle", "update_goal_task ") + theme.fg("muted", summary), 0, 0);
	},
	renderResult(result, _options, theme) {
		return renderGoalResult(result, _options, theme);
	},
}));
}
