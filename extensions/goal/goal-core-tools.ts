import { type AgentToolResult, type ExtensionContext, defineTool } from "@earendil-works/pi-coding-agent";
import type { GoalCore } from "./goal-state.ts";
import { StringEnum } from "../shared/string-enum.ts";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { planUpdateGoal } from "./goal-tool-inputs.ts";
import { renderGoalResult } from "./goal-format.ts";
import { runGoalAgentPauseFlow } from "./goal-core-tools/agent-pause-flow.ts";
import { runGoalBlockedFlow } from "./goal-core-tools/blocked-flow.ts";
import { registerCreateGoalTool } from "./goal-core-tools/create-goal-tool.ts";
import { registerGetGoalTool } from "./goal-core-tools/get-goal-tool.ts";

export function registerCoreTools(
	core: GoalCore,
	deps: {
		runGoalCompletionFlow: (core: GoalCore, ctx: ExtensionContext, completionSummary?: string) => Promise<AgentToolResult<unknown>>;
	},
): void {
	const { pi } = core;

	registerGetGoalTool(core);
	registerCreateGoalTool(core);

pi.registerTool(defineTool({
	name: "update_goal",
	label: "Update Goal",
	description: "Update lifecycle status or optionally save continuation. New waits require strictExecutionContract opt-in. Wait: future ISO deadline; reuse wait_id/deadline without polling on recheck. Completion is audited.",
	promptSnippet: "Complete, block, pause, or optionally save a scheduling decision.",
	promptGuidelines: [],
	parameters: Type.Object({
		status: Type.Optional(StringEnum(["complete", "blocked", "paused"] as const, { description: "Exclusive with continuation." })),
		continuation: Type.Optional(Type.Union([
			Type.Object({ kind: Type.Literal("ready") }, { additionalProperties: false }),
			Type.Object({ kind: Type.Literal("wait"), reason: Type.String({ minLength: 1, maxLength: 2000 }), deadline: Type.String(), wait_id: Type.Optional(Type.String()), polling: Type.Optional(Type.Object({ interval_seconds: Type.Integer({ minimum: 1, maximum: 2147483 }), max_checks: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }, { additionalProperties: false })) }, { additionalProperties: false }),
		])),
		reason: Type.Optional(Type.String({ description: "Required when status is paused or blocked: describe the concrete blocker." })),
		attempted_actions: Type.Optional(Type.Array(Type.String({ maxLength: 240 }), { maxItems: 8, description: "Actions attempted against the blocker." })),
		suggested_action: Type.Optional(Type.String({ description: "Optional suggested next step when status is paused." })),
		completion_summary: Type.Optional(Type.String({ description: "Untrusted completion claim; never evidence." })),
	}, { additionalProperties: false }),
	executionMode: "sequential",
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
  const planned = planUpdateGoal(params);
  if (!planned.ok) return {isError: true, content: [{type: "text", text: planned.message}], details: {}, terminate: false};
  core.flushGoalTransaction(ctx);
  const plan = planned.plan;
  switch (plan.action) {
   case "continuation": return core.scheduler.declare(ctx, plan.continuation);
   case "blocked": return runGoalBlockedFlow(core, ctx, plan.reason, plan.attemptedActions);
   case "paused": return runGoalAgentPauseFlow(core, ctx, plan.reason, plan.suggestedAction);
   case "complete": return deps.runGoalCompletionFlow(core, ctx, plan.completionSummary);
  }
	},
	renderCall(args, theme) {
		return new Text(theme.fg("toolTitle", "update_goal ") + theme.fg("muted", args?.status ?? ""), 0, 0);
	},
	renderResult(result, _options, theme) {
		return renderGoalResult(result, _options, theme);
	},
}));
}
