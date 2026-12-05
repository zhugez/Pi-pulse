import type { GoalCore } from "../goal-state.ts";
import { StringEnum } from "../../shared/string-enum.ts";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { buildGoalCreatedReport } from "../goal-policy.ts";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { deriveTasksFromObjective } from "../goal-task-derive.ts";
import { detailedSummary, goalDetails, renderGoalResult } from "../goal-format.ts";
import { extractVerificationContract } from "../goal-contract.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { otherOpenGoalCount } from "../goal-pool.ts";
import { validateTokenBudgetInput } from "../goal-record.ts";

export function registerCreateGoalTool(core: GoalCore): void {
	const { pi } = core;

pi.registerTool(defineTool({
	name: "create_goal",
	label: "Create Goal",
	description: "Create and focus a persistent goal only on explicit user request; other open goals remain unchanged.",
	promptSnippet: "Create a goal only when explicitly requested.",
	promptGuidelines: ["Never infer persistent goals, Sisyphus mode, or token budgets from an ordinary task. The objective must faithfully preserve all user requirements and ordered steps."],
	parameters: Type.Object({
		objective: Type.String({ description: "Full objective; preserve ordered steps and done criteria." }),
		mode: Type.Optional(StringEnum(["regular", "sisyphus"] as const, { description: "Default regular; sisyphus only if requested." })),
		token_budget: Type.Optional(Type.Integer({ minimum: 1, description: "Whole-token budget, only if supplied by the user." })),
	}, { additionalProperties: false }),
	executionMode: "sequential",
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		core.reconcileFocusedGoalFromDisk(ctx);
		const objective = params.objective.trim();
		if (!objective) throw new Error("create_goal requires a non-empty objective.");
		const objectiveMaxChars = loadGoalSettings(ctx.cwd).objectiveMaxChars ?? 0;
		if (objectiveMaxChars > 0 && objective.length > objectiveMaxChars) {
			return {
				content: [{ type: "text", text: `create_goal objective exceeds ${objectiveMaxChars} characters (${objective.length}). Shorten the objective or raise the max objective length setting.` }],
				details: goalDetails(core.state.goal),
			};
		}
		const sisyphusFlag = params.mode === "sisyphus";
		let tokenBudget: number | undefined;
		if (params.token_budget !== undefined) {
			// Tool callers are untrusted: re-validate the budget beyond the schema.
			const budgetGate = validateTokenBudgetInput(params.token_budget);
			if (!budgetGate.ok) {
				return {
					content: [{ type: "text", text: budgetGate.message }],
					details: goalDetails(core.state.goal),
				};
			}
			tokenBudget = budgetGate.value;
		}
		const { objective: cleanedObjective, verificationContract } = extractVerificationContract(objective);
		core.replaceGoal(
			{ objective: cleanedObjective, autoContinue: true, sisyphus: sisyphusFlag },
			ctx,
			true,
			verificationContract,
			tokenBudget,
		);
		const created = core.state.goal;
		const otherCount = otherOpenGoalCount(core.goalsById, core.focusedGoalId);
		const otherLine = otherCount > 0
			? `\n${otherCount} other open goal${otherCount === 1 ? "" : "s"} remain in .pi/goals — this goal is now the session focus.`
			: "";
		// F2: the agent path stays tool-driven — surface the derivable task plan
		// as guidance so the agent proposes it via set_goal_tasks.
		const derived = !created?.taskList ? deriveTasksFromObjective(cleanedObjective) : null;
		const bootstrapLine = derived && derived.length > 0
			? `\n\nThe objective contains ${derived.length} ordered step${derived.length === 1 ? "" : "s"}; propose them as the task tree with set_goal_tasks if the user wants tracked milestones.`
			: "";
		return {
			content: [{ type: "text", text: `${buildGoalCreatedReport({ objective: created?.objective ?? objective, detailedSummary: detailedSummary(created), tokenBudget: created?.tokenBudget })}${bootstrapLine}${otherLine}` }],
			details: goalDetails(created),
			terminate: true,
		};
	},
	renderCall(args, theme) {
		const prefix = args?.mode === "sisyphus" ? "create_goal sisyphus " : "create_goal ";
		return new Text(theme.fg("toolTitle", prefix) + theme.fg("muted", args?.objective ?? ""), 0, 0);
	},
	renderResult(result, _options, theme) {
		return renderGoalResult(result, _options, theme);
	},
}));
}
