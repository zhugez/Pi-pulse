/**
 * Task-tool support for the Stage 4 consolidation:
 * flat parent-linked `set_goal_tasks` input → recursive GoalTask[] tree,
 * with the same validation rules the recursive path enforced (unique ids,
 * non-empty titles, existing parents, acyclic, ≤50 tasks, configured depth,
 * valid lightweight-subtask placement), plus id-stable merging that preserves
 * status/evidence/timestamps for matching ids.
 */

import { registerSetGoalTasksTool } from "./goal-task-tools/set-goal-tasks-tool.ts";
import { registerUpdateGoalTaskTool } from "./goal-task-tools/update-goal-task-tool.ts";
export { MAX_TASKS, convertFlatTasks, countTasks, mergeTasksWithExisting } from "./goal-task-tools/flat-tasks.ts";
export type { FlatTaskConversion, FlatTaskInput, FlatTaskListInput } from "./goal-task-tools/flat-tasks.ts";

export type { TaskProgressInput } from "./goal-tool-inputs.ts";

// ── Tool registration (moved from goal-tools.ts in the Stage 5 module split) ─

export function registerTaskTools(core: import("./goal-state.ts").GoalCore): void {
	registerSetGoalTasksTool(core);
	registerUpdateGoalTaskTool(core);
}
