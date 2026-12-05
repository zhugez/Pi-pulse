import { randomUUID } from "node:crypto";
import type { GoalRecord } from "../goal-record.ts";
import type { GoalContinuation, GoalSchedulerState } from "../goal-scheduler-state.ts";

export function implicitReady(s: GoalSchedulerState): void {
	s.phase = "ready"; s.dispatch = undefined; s.generation = randomUUID();
	s.decision = { kind: "ready", purpose: "ready" };
}
/** Content identity used to detect whether an idle run changed the goal. */
export function goalContent(goal: GoalRecord | null): string | undefined {
	return goal ? JSON.stringify([goal.objective, goal.sisyphus, goal.verificationContract, goal.taskList, goal.currentTaskId]) : undefined;
}
export function paceIdle(s: GoalSchedulerState, goal: GoalRecord, runHadWork: boolean, runGoalContent: string | undefined): void {
	if (runHadWork || goalContent(goal) !== runGoalContent) {
		s.idle = undefined;
		return;
	}
	// One immediate reasoning-only continuation, then 30s, 60s, 120s,
	// 240s and 300s. Saturate the streak to keep long-running state bounded.
	const runs = Math.min(6, (s.idle?.runs ?? 0) + 1);
	const delay = runs === 1 ? 0 : Math.min(300_000, 30_000 * 2 ** (runs - 2));
	s.idle = { runs, nextAt: Date.now() + delay };
}
export function idleDelay(s: GoalSchedulerState): number {
	return s.phase === "ready" && s.decision?.kind === "ready" && s.decision.purpose === "ready"
		? Math.max(0, (s.idle?.nextAt ?? 0) - Date.now()) : 0;
}

/** Validate a wait declaration and record it on `s` (new wait or same-id re-declaration). */
export function applyWaitDeclaration(s: GoalSchedulerState, input: Extract<GoalContinuation, { kind: "wait" }>): void {
	if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 2000) throw new Error("wait requires a nonempty reason (at most 2000 characters).");
	const deadline = Date.parse(input.deadline);
	if (!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(input.deadline) || !Number.isSafeInteger(deadline) || deadline <= Date.now()) throw new Error("wait requires a future ISO deadline with a timezone.");
	if (s.wait) {
		if (input.wait_id !== s.wait.id || deadline !== s.wait.deadline) throw new Error("Re-declare the current wait_id with its original deadline; checks cannot be reset.");
		if (input.polling && (input.polling.interval_seconds * 1000 !== s.wait.intervalMs || input.polling.max_checks !== s.wait.remainingChecks)) throw new Error("Existing wait polling cannot be reset; omit polling when re-declaring wait_id.");
		s.wait.token = randomUUID(); s.wait.signalled = false;
		if (s.wait.intervalMs) s.wait.nextCheckAt = Date.now() + s.wait.intervalMs;
	} else {
		if (input.wait_id) throw new Error("Unknown wait_id.");
		const polling = input.polling;
		if (polling && (!Number.isSafeInteger(polling.interval_seconds) || polling.interval_seconds < 1 || polling.interval_seconds > 2_147_483 || !Number.isSafeInteger(polling.max_checks) || polling.max_checks < 1)) throw new Error("Polling requires positive whole interval_seconds (at most 2147483) and max_checks.");
		s.wait = { id: randomUUID(), token: randomUUID(), reason: input.reason.trim(), deadline,
			...(polling ? { intervalMs: polling.interval_seconds * 1000, remainingChecks: polling.max_checks, nextCheckAt: Date.now() + polling.interval_seconds * 1000 } : {}) };
	}
	s.phase = "waiting"; s.decision = { kind: "wait" };
}

/** Consume one allowance run for the authorized dispatch; throws when nothing authorizes it. */
export function claimDispatch(s: GoalSchedulerState): Record<string, unknown> {
	let kind = s.phase === "ready" && s.decision?.kind === "ready" ? s.decision.purpose : undefined;
	if (s.phase === "waiting" && s.wait) {
		if (s.wait.signalled) kind = "wake";
		else if (s.wait.nextCheckAt !== undefined && s.wait.nextCheckAt <= Date.now() && (s.wait.remainingChecks ?? 0) > 0) { kind = "check"; s.wait.remainingChecks!--; }
	}
	if (!kind) throw new Error("No scheduling decision authorizes this checkpoint.");
	s.used++; s.phase = "claimed"; s.dispatch = { id: randomUUID(), kind, claimedAt: Date.now() };
	if (kind === "repair") s.repairUsed = true;
	else if (kind !== "recovery") s.repairUsed = false;
	if (s.wait) { s.wait.signalled = false; s.wait.token = randomUUID(); }
	return { generation: s.generation, dispatchId: s.dispatch.id };
}
