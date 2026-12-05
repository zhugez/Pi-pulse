import { commandHint, commandInstructions } from "../goal-controls.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { buildPostCompactionGoalDelta } from "../goal-compaction.ts";
import { latestAuditorResultForGoal, readGoalLedger, goalRuntimeEvents } from "../goal-ledger.ts";
import { shouldInjectPostCompactReminder } from "../goal-policy.ts";
import { formatTokenValue } from "../goal-core.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { modelBudgetLine, budgetRemaining } from "../goal-accounting.ts";
import { otherOpenGoalCount } from "../goal-pool.ts";
import { goalPromptParts, staleContinuationPrompt, unfocusedOpenGoalsPrompt, untrustedObjectiveBlock } from "../prompts/goal-prompts.ts";
import type { GoalCore } from "../goal-state.ts";

/** Request-only state: no live counters, focus, or reminders enter the system prefix. */
/** Request-only goal state split into a rarely-changing policy block and per-turn counters. Other branches are stable-only. */
export function currentGoalContextParts(core: GoalCore, ctx: ExtensionContext): { state: string; counters?: string } | undefined {
	const checkpoint = core.runtime.getCheckpointGoalId();
	if (checkpoint !== null && (core.scheduler.isDenied() || !core.isActionableContinuationGoal(checkpoint))) {
		return { state: staleContinuationPrompt(checkpoint, core.state.goal) };
	}
	// Several prompt enrichments may need the same ledger snapshot. Keep one
	// local read for this hook instead of repeatedly traversing the cached
	// ledger when rejection and post-compaction steering overlap.
	let promptLedger: ReturnType<typeof readGoalLedger> | undefined;
	const getPromptLedger = () => promptLedger ??= { events: core.state.goal ? goalRuntimeEvents(ctx, core.state.goal.id) : [], malformed: 0 };

	if (!core.state.goal) {
		// Issue #72: hideUnfocusedPrompt opts out of the model-facing
		// unfocused reminder only. The stale-checkpoint guard above and
		// all focused-goal context below are unaffected.
		if (loadGoalSettings(ctx.cwd).hideUnfocusedPrompt === true) return;
		const openCount = otherOpenGoalCount(core.goalsById, null);
		if (openCount > 0) {
			return { state: commandInstructions(unfocusedOpenGoalsPrompt(openCount), core.loadedCommands) };
		}
		return;
	}
	if (core.state.goal.status === "complete") return;
	if (core.state.goal.status === "paused") {
		const current = core.state.goal;
		const pauseExtras: string[] = [];
		if (current.stopReason === "agent") {
			pauseExtras.push("");
			pauseExtras.push(`Pause reason: ${current.pauseReason ?? "(unknown)"}`);
			if (current.pauseSuggestedAction) pauseExtras.push(`Suggested action: ${current.pauseSuggestedAction}`);
		}
			// Inject durable auditor feedback if available
			let auditorExtra = "";
			try {
				const ledger = getPromptLedger();
			const auditorResult = latestAuditorResultForGoal(ledger.events, current.id);
			if (auditorResult && auditorResult.verdict === "disapproved") {
				auditorExtra = `\n\n[AUDITOR REJECTION] An independent auditor previously rejected a completion request for this goal. Reason: ${auditorResult.report.slice(0, 300)}\nAddress the auditor's objections before requesting completion again.`;
			}
		} catch {
			// Ledger read failure should not break the prompt
		}
	return { state: `[PI GOAL PAUSED goalId=${current.id}]\n${untrustedObjectiveBlock(current)}${pauseExtras.join("\n")}${auditorExtra}\n\nThe goal is paused. Do not autonomously continue substantive work unless the user resumes it with ${commandHint("goal-resume", core.loadedCommands)}. If the user explicitly asks to finish the paused goal and the objective is already satisfied based on available evidence, you may call update_goal({status: "complete"}). To abandon a goal, the user runs ${commandHint("goal-clear", core.loadedCommands)}. Do not report the goal blocked in response to a pause.` };
	}
	// Token-budget-limited goals get one-time wrap-up steering: summarize,
	// do not start new substantive work, never claim completion unless real.
	if (core.state.goal?.status === "budget_limited") {
		const limitedGoal = core.state.goal;
		const budgetText = modelBudgetLine(limitedGoal);
		// E4: surface the remaining-vs-overshoot fact in the wrap-up steering.
		const remaining = budgetRemaining(limitedGoal);
		const balanceText = typeof remaining === "number"
			? remaining < 0
				? ` — ${formatTokenValue(-remaining)} over the budget`
				: ` — ${formatTokenValue(remaining)} remaining`
			: "";
		const reminder = core.runtime.consumePostBudgetReminder()
			? `\n\n[TOKEN BUDGET REACHED goalId=${limitedGoal.id}]\nThe goal's lifetime token-spending cap (not context capacity) has been reached${budgetText ? ` (${budgetText}${balanceText})` : ""}. Wrap up the current work in one final response: summarize what was accomplished and what remains, do not start new substantive work, and do not claim the goal is complete unless it actually is. To continue, the user can use ${commandHint("goal-tweak", core.loadedCommands)} to raise or remove the token budget.`
			: "";
	return { state: `[PI GOAL BUDGET LIMITED goalId=${limitedGoal.id}]\n${untrustedObjectiveBlock(limitedGoal)}${budgetText ? `\n${budgetText}` : ""}${reminder}` };
	}
  if (core.state.goal.status === "blocked") {
   const blocked = core.state.goal;
   return { state: `[PI GOAL BLOCKED goalId=${blocked.id}]\n${untrustedObjectiveBlock(blocked)}\nBlocker: ${blocked.pauseReason ?? "unspecified"}\nThe goal is blocked; the user must run ${commandHint("goal-resume", core.loadedCommands)} before goal work continues.` };
  }
	const activeGoal = core.state.goal;
	const settings = loadGoalSettings(ctx.cwd);
	const { state: policy, counters } = goalPromptParts(activeGoal, { ...settings, commands: core.loadedCommands }, ctx.getContextUsage?.());
	// Rare transitional steering rides in the stable block; per-turn usage and
	// scheduling counters stay in the volatile block so retention grows slowly.
	let state = policy;
	// F5: [GOAL STALLED] steering note when the detector fired.
	const stalledNote = core.checkStall(ctx);
	if (stalledNote) state += stalledNote;
	// Inject durable auditor feedback if the latest result was a rejection
	try {
		const ledger = getPromptLedger();
		const auditorResult = latestAuditorResultForGoal(ledger.events, activeGoal.id);
		if (auditorResult && auditorResult.verdict === "disapproved" && ledger.events.some((e) => e.type === "completion_requested" && e.goalId === activeGoal.id)) {
			state = `${state}\n\n[AUDITOR REJECTION goalId=${activeGoal.id}]\nAn independent auditor previously rejected a completion request for this goal. Reason: ${auditorResult.report.slice(0, 300)}\nAddress the auditor's objections before requesting completion again.`;
		}
	} catch {
		// Ledger read failure should not break the prompt
	}
	if (core.runtime.isPostCompactReminderPending() && shouldInjectPostCompactReminder({ pending: true, goal: activeGoal })) {
		core.runtime.clearPostCompactReminder();
		// PR E §62: post-compaction DELTA — the current goal block already
		// carries objective/policy/task gate/contract; inject only what
		// compaction may have lost. Falls back to a generic note on ledger
		// read failure.
		try {
			const ledger = getPromptLedger();
			const otherOpenCount = core.openGoals().filter((g) => g.id !== activeGoal.id).length;
			const delta = buildPostCompactionGoalDelta({ goal: activeGoal, ledgerEvents: ledger.events, otherOpenCount });
			state = `${state}\n\n${delta}`;
		} catch {
			state = `${state}\n\n[POST-COMPACTION RESYNC goalId=${core.state.goal.id}]\nThe conversation was just compacted. Re-read the objective and continue from the actual artifacts/state; do not rely on memory of the prior chat.`;
		}
	}
	return { state, counters };
}
