import type { GoalRecord } from "../goal-record.ts";
import { statusLabel } from "../goal-core.ts";

/**
 * Escape operator/model-controlled payloads before interpolating them between
 * XML-ish delimiters in the auditor prompt, so a payload containing
 * `</objective>` (or other delimiter text) cannot close the block early and
 * have the remainder read as instructions. Entities stay human-readable.
 */
export function escapePromptPayload(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * §61: goal metadata WITHOUT the objective or task tree — those appear exactly
 * once each in their own blocks. Replaces detailedSummary in the auditor prompt.
 */
export function minimalGoalMetadata(goal: GoalRecord): string {
	return [
		`Goal id: ${goal.id}`,
		`Status: ${statusLabel(goal)}`,
		`Mode: ${goal.sisyphus ? "sisyphus" : "regular"}`,
		goal.tokenBudget ? `Lifetime spending cap: ${goal.tokenBudget} tokens (${goal.usage.tokensUsed} cumulatively used; not context occupancy)` : undefined,
	].filter(Boolean).join("\n");
}
