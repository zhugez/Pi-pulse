import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nowIso, type GoalRecord } from "../goal-record.ts";
import type { GoalService } from "../goal-service.ts";
import { loadGoalSettings } from "../goal-settings.ts";

export function createGoalStallMonitor(getGoal: () => GoalRecord | null, goalService: GoalService) {
	let lastGoalActivityAt = Date.now();
	let stallNotified = false;

	function touchGoalActivity(): void {
		lastGoalActivityAt = Date.now();
		stallNotified = false;
	}

	function checkStall(ctx: ExtensionContext): string {
		const goal = getGoal();
		if (!goal || goal.status !== "active" || !goal.autoContinue) return "";
		const timeoutMinutes = loadGoalSettings(ctx.cwd).stallTimeoutMinutes ?? 0;
		if (timeoutMinutes <= 0 || stallNotified) return "";
		const idleMs = Date.now() - lastGoalActivityAt;
		if (idleMs < timeoutMinutes * 60_000) return "";
		stallNotified = true;
		const goalId = goal.id;
		try {
			goalService.appendEvents(ctx, [{
				type: "goal_stalled",
				goalId,
				reason: `No continuation or tool activity for ${timeoutMinutes} minute${timeoutMinutes === 1 ? "" : "s"}.`,
				at: nowIso(),
			}]);
		} catch {
			// Stall detection must never crash the turn.
		}
		ctx.ui.notify(`Goal stalled: no activity for ${timeoutMinutes} minute${timeoutMinutes === 1 ? "" : "s"}.`, "warning");
		return `\n\n[GOAL STALLED goalId=${goalId}]\nNo continuation or tool activity for ${timeoutMinutes} minute${timeoutMinutes === 1 ? "" : "s"}. Report your progress or ask the user to pause or resume the goal.`;
	}

	return { touchGoalActivity, checkStall, isStalled: () => stallNotified };
}
