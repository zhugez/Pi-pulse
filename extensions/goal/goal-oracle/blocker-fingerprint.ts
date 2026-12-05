import { createHash } from "node:crypto";
import type { GoalLedgerEvent } from "../goal-ledger.ts";
import type { GoalRecord } from "../goal-record.ts";

// ── blocker fingerprint ─────────────────────────────────────────────────────

function normalizeBlockerReason(reason: string): string {
	return reason.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Stable short hash over task-tree shape + contracts (not usage/timestamps). */
function taskStateFingerprint(goal: GoalRecord): string {
	const lines: string[] = [];
	const walk = (tasks: NonNullable<GoalRecord["taskList"]>["tasks"], depth: number): void => {
		for (const t of tasks) {
			lines.push(`${depth}:${t.id}:${t.status}:${t.verificationContract ?? ""}`);
			if (t.subtasks) walk(t.subtasks, depth + 1);
		}
	};
	if (goal.taskList) walk(goal.taskList.tasks, 0);
	return createHash("sha256").update(lines.join("|")).digest("hex").slice(0, 16);
}

export interface BlockerFingerprintInput {
	goalId: string;
	objectiveHash: string;
	verificationContractHash: string;
	taskStateHash: string;
	currentTaskId?: string;
	normalizedReason: string;
}

/**
 * Distinguishes materially different blockers without changing when usage,
 * elapsed time, or revision counters change.
 */
export function buildBlockerFingerprint(goal: GoalRecord, reason: string): string {
	const input: BlockerFingerprintInput = {
		goalId: goal.id,
		objectiveHash: createHash("sha256").update(goal.objective).digest("hex").slice(0, 16),
		verificationContractHash: createHash("sha256").update(goal.verificationContract ?? "").digest("hex").slice(0, 16),
		taskStateHash: taskStateFingerprint(goal),
		currentTaskId: goal.currentTaskId,
		normalizedReason: normalizeBlockerReason(reason),
	};
	return createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 24);
}

// ── ledger reconstruction ───────────────────────────────────────────────────

export interface OracleConsultState {
	result?: { adviceId: string; disposition: "actionable" | "needs_human" | "insufficient_context"; summary: string };
	failedAttempts: number;
	lastFailure?: { errorCode: "config" | "provider" | "aborted" | "invalid_output"; message: string };
	followupAttempted: boolean;
}

/** Reconstruct per-fingerprint consult state from raw ledger events. */
export function oracleStateForFingerprint(events: readonly GoalLedgerEvent[], goalId: string, fingerprint: string): OracleConsultState {
	const state: OracleConsultState = { failedAttempts: 0, followupAttempted: false };
	for (const event of events) {
		if (event.type !== "oracle_started" && event.type !== "oracle_result" && event.type !== "oracle_failed" && event.type !== "oracle_followup_attempted") continue;
		if (event.goalId !== goalId || event.fingerprint !== fingerprint) continue;
		switch (event.type) {
			case "oracle_result":
				state.result = { adviceId: event.adviceId, disposition: event.disposition, summary: event.summary };
				break;
			case "oracle_failed":
				state.failedAttempts += 1;
				state.lastFailure = { errorCode: event.errorCode, message: event.message };
				break;
			case "oracle_followup_attempted":
				state.followupAttempted = true;
				break;
			default:
				break;
		}
	}
	return state;
}
