import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { budgetReached, type GoalAccounting } from "../goal-accounting.ts";
import { commandHint, type GoalCommands } from "../goal-controls.ts";
import { nowIso, type GoalRecord } from "../goal-record.ts";
import type { GoalRuntime } from "../goal-runtime.ts";
import type { GoalService } from "../goal-service.ts";

export interface GoalBudgetDeps {
	goalService: GoalService;
	runtime: GoalRuntime;
	accounting: GoalAccounting;
	/** "goalId:budget:threshold" keys already announced. */
	budgetWarningsFired: Set<string>;
	loadedCommands: GoalCommands | undefined;
	updateUI(ctx: ExtensionContext): void;
}

/** Budget warnings and the budget_limited transition after an accounting charge. */
export function applyGoalBudget(ctx: ExtensionContext, budgetGoal: GoalRecord | null, deps: GoalBudgetDeps): void {
	const { goalService, runtime, accounting, budgetWarningsFired, updateUI } = deps;
	// One warning per accounting update, even when several thresholds are crossed.
	if (budgetGoal && budgetGoal.status === "active" && typeof budgetGoal.tokenBudget === "number" && budgetGoal.tokenBudget > 0 && budgetGoal.usage.tokensUsed > 0) {
		const pct = budgetGoal.usage.tokensUsed / budgetGoal.tokenBudget;
		const crossed = [0.5, 0.75, 0.9].filter(threshold => pct >= threshold && !budgetWarningsFired.has(`${budgetGoal.id}:${budgetGoal.tokenBudget}:${threshold}`));
		for (const threshold of crossed) budgetWarningsFired.add(`${budgetGoal.id}:${budgetGoal.tokenBudget}:${threshold}`);
		if (crossed.length) {
			try {
				goalService.appendEvents(ctx, [{type: "goal_budget_warning", goalId: budgetGoal.id, budget: budgetGoal.tokenBudget, tokensUsed: budgetGoal.usage.tokensUsed, pct: Math.round(pct * 100), at: nowIso()}]);
			} catch { /* Alert must never crash the turn. */ }
			ctx.ui.notify(`Token budget ${Math.round(pct * 100)}% used (${budgetGoal.usage.tokensUsed}/${budgetGoal.tokenBudget} tokens). Use ${commandHint("goal-tweak", deps.loadedCommands)} to change or remove the budget.`, "warning");
		}
	}

	// Token-budget transition: when accounted usage reaches the budget, mark the
	// goal budget_limited exactly once (status no longer active, so accounting
	// stops and the transition cannot re-fire), emit the ledger event, arm the
	// one-time wrap-up steering, and cancel pending continuations.
	if (budgetGoal && budgetGoal.status === "active" && typeof budgetGoal.tokenBudget === "number" && budgetReached(budgetGoal)) {
		const transition = goalService.apply(ctx, {
			reconcile: false,
			mutate: (g) => ({ ...g, status: "budget_limited" as const, updatedAt: nowIso() }),
			ledger: (written) => [{
				type: "goal_budget_limited",
				goalId: written.id,
				budget: budgetGoal.tokenBudget ?? 0,
				tokensUsed: written.usage.tokensUsed,
				at: written.updatedAt,
			}],
		});
		if (transition.ok) {
			runtime.armPostBudgetReminder();
			runtime.clearContinuationState();
			accounting.clear();
			updateUI(ctx);
		}
	}
}
