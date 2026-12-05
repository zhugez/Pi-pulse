import { statusLabel, truncateText } from "../../goal-core.ts";
import type { GoalRecord } from "../../goal-record.ts";

export function staleContinuationPrompt(staleGoalId: string, current: GoalRecord | null): string {
	const currentLine = current
		? `Current goal: ${current.id} (${statusLabel(current)}) - ${truncateText(current.objective)}`
		: "Current goal: none";
	return `[GOAL STALE goalId=${staleGoalId}]
This queued goal checkpoint no longer matches the active goal.
${currentLine}

Do not perform task work for this stale checkpoint. Do not call tools. Reply briefly that the queued checkpoint is no longer active. If a different active pi goal is in force, continue that goal in your next response.`;
}

export function unfocusedOpenGoalsPrompt(openGoalCount: number): string {
	return [
		"[PI GOAL UNFOCUSED]",
		`${openGoalCount} open pi goal${openGoalCount === 1 ? " exists" : "s exist"}, but this session has no focused goal.`,
		"Do not choose or switch focus autonomously. Focus is human-owned intent.",
		"Ask the user to run /goal-focus, /goal-list, or /goal-resume before doing goal work.",
	].join("\n");
}
