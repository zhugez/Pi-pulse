import type { GoalCore } from "../goal-state.ts";
import type { AgentToolResult, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { commandHint } from "../goal-controls.ts";
import { goalDetails } from "../goal-format.ts";
import { nowIso } from "../goal-record.ts";
import { validateGoalAgentPause } from "../goal-policy.ts";

/**
 * Agent-initiated immediate pause (Stage 5.1-C): update_goal({status:
 * "paused"}) with a required reason pauses an active goal right away and
 * records goal_paused with source "agent". It is distinct from blocked
 * (three-consecutive-turn gate) and from the user-owned pause/resume
 * commands.
 */
export async function runGoalAgentPauseFlow(core: GoalCore, ctx: ExtensionContext, reason: string | undefined, suggestedAction: string | undefined): Promise<AgentToolResult<unknown>> {
	core.reconcileFocusedGoalFromDisk(ctx);
	const gate = validateGoalAgentPause({ goal: core.state.goal, runningGoalId: core.runningGoalId });
	if (!gate.ok) {
		return { content: [{ type: "text", text: gate.message }], details: goalDetails(core.state.goal) };
	}
	const trimmedReason = reason?.trim() ?? "";
	if (!trimmedReason) {
		return { content: [{ type: "text", text: 'update_goal({ status: "paused" }) requires a "reason" describing why the work is pausing.' }], details: goalDetails(core.state.goal) };
	}
	if (!core.state.goal) throw new Error("Goal disappeared during pause validation.");
	core.accountProgress(ctx);
	const trimmedAction = suggestedAction?.trim();
	const result = core.goalService.apply(ctx, {
		reconcile: false,
		refreshFromDisk: true,
		mutate: (g) => ({
			...g,
			status: "paused" as const,
			autoContinue: false,
			stopReason: "agent" as const,
			pauseReason: trimmedReason,
			pauseSuggestedAction: trimmedAction || undefined,
			updatedAt: nowIso(),
		}),
		ledger: (written) => [{
			type: "goal_paused" as const,
			goalId: written.id,
			reason: written.pauseReason ?? trimmedReason,
			suggestedAction: written.pauseSuggestedAction,
			source: "agent",
			at: written.updatedAt,
		}],
	});
	if (result.ok) {
		core.clearContinuationState();
		core.clearActiveAccounting();
		if (result.goal) core.runtime.markTurnStopped(result.goal.id);
		core.updateUI(ctx);
		const suggestion = trimmedAction ? ` Suggested next step: ${trimmedAction}` : "";
		return {
			content: [{ type: "text", text: `Goal paused by the agent: ${trimmedReason}.${suggestion} Stop now; the user can resume with ${commandHint("goal-resume", core.loadedCommands)} or revise with ${commandHint("goal-tweak", core.loadedCommands)}.` }],
			details: goalDetails(core.state.goal, `Pause reason: ${trimmedReason}${trimmedAction ? `\nSuggested action: ${trimmedAction}` : ""}`), // E7
			terminate: true,
		};
	}
	// The mutation failed: surface the conflict instead of claiming the goal is
	// paused, and keep the turn alive so the agent can retry.
	return {
		content: [{ type: "text", text: `Goal pause update failed: ${result.message ?? "the state mutation was rejected"}. The goal was NOT paused. Retry after resolving the conflict.` }],
		details: goalDetails(core.state.goal),
		terminate: false,
	};
}
