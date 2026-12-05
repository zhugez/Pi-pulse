import type { GoalCore } from "../goal-state.ts";
import type { AgentToolResult, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type ResolvedGoalOracleSettings, loadSettingsSnapshot } from "../goal-settings.ts";
import { armOracleAdvice, buildBlockerFingerprint, consumeOracleFollowupMarker, hasPendingOracleAdviceForFocusedGoal, renderActionableOracleAdvice, renderOracleAdviceReminder, runBlockerOracle } from "../goal-oracle.ts";
import { goalDetails } from "../goal-format.ts";
import { goalOracleState } from "../goal-ledger.ts";
import { nowIso } from "../goal-record.ts";
import { validateGoalBlock } from "../goal-policy.ts";

// ── update_goal: the model's terminal-outcome surface (Stage 3) ────────
// complete → the independent auditor verifies from actual evidence (no
// paperwork field); blocked → a distinct agent-blocked state that stops
// continuation. The three-consecutive-turn blocker rule is prompt policy.
export async function runGoalBlockedFlow(core: GoalCore, ctx: ExtensionContext, reasonInput?: string, attemptedActions: string[] = []): Promise<AgentToolResult<unknown>> {
	core.reconcileFocusedGoalFromDisk(ctx);
	const gate = validateGoalBlock({ goal: core.state.goal, runningGoalId: core.runningGoalId });
	if (!gate.ok) {
		return {
			content: [{ type: "text", text: gate.message }],
			details: goalDetails(core.state.goal),
		};
	}
	if (!core.state.goal) throw new Error("Goal disappeared during blocked validation.");

	// Issue #26: the blocker reason is now required for update_goal(blocked) —
	// it feeds the fingerprint, the ledger event, and the user-facing report.
	const reason = reasonInput?.trim() ?? "";
	if (!reason) {
		return {
			content: [{ type: "text", text: 'update_goal({ status: "blocked" }) requires a "reason" describing the concrete blocker. The goal remains active.' }],
			details: goalDetails(core.state.goal),
			terminate: false,
		};
	}

	const commitBlocked = (): AgentToolResult<unknown> => {
		const result = core.goalService.apply(ctx, {
			reconcile: false,
			refreshFromDisk: true,
			mutate: (g) => ({
				...g,
				status: "blocked" as const,
				stopReason: "agent" as const,
				pauseReason: reason,
				updatedAt: nowIso(),
			}),
			ledger: (written) => [{
				type: "goal_blocked",
				goalId: written.id,
				reason: written.pauseReason ?? "blocked",
				source: "agent",
				at: written.updatedAt,
			}],
		});
		if (!result.ok) {
			return {
				content: [{ type: "text", text: `Goal blocked state update failed: ${result.message ?? "the state mutation was rejected"}. The goal was NOT marked blocked. Retry after resolving the conflict.` }],
				details: goalDetails(core.state.goal),
				terminate: false,
			};
		}
		core.clearContinuationState();
		core.clearActiveAccounting();
		if (result.goal) core.runtime.markTurnStopped(result.goal.id);
		core.updateUI(ctx);
		return {
			content: [{
				type: "text",
				text: "Goal blocked. Continuation stopped; the goal is waiting for the user to resume, revise, or clear it. Stop now; do not start another tool call.",
			}],
			details: goalDetails(core.state.goal),
			terminate: true,
		};
	};

	// Oracle disabled: existing block transition, unchanged behavior.
	const settingsSnapshot = loadSettingsSnapshot(ctx.cwd);
	const oracleSettings = settingsSnapshot.value.oracle;
	if (!oracleSettings?.enabled) return commitBlocked();

	// ── opt-in Oracle flow (issue #26) ───────────────────────────────────
	const goalAtBlock = core.state.goal;
	const focusToken = core.focusedOperationToken(goalAtBlock.id);
	const fingerprint = buildBlockerFingerprint(goalAtBlock, reason);
	const consult = goalOracleState(ctx, goalAtBlock.id, fingerprint);

	// One actionable result already exists.
	if (consult.result?.disposition === "actionable") {
		if (!consult.followupAttempted && !hasPendingOracleAdviceForFocusedGoal(goalAtBlock.id)) {
			// Re-arm without consulting again and refuse the block.
			const adviceText = renderOracleAdviceReminder({
				goalId: goalAtBlock.id,
				fingerprint,
				adviceId: consult.result.adviceId,
				text: consult.result.summary,
			});
			return {
				content: [{ type: "text", text: `${adviceText}\n\nThe goal was NOT marked blocked.` }],
				details: goalDetails(goalAtBlock),
				terminate: false,
			};
		}
		return commitBlocked();
	}
	if (consult.result?.disposition === "needs_human" || consult.result?.disposition === "insufficient_context") {
		return commitBlocked();
	}
	if (consult.failedAttempts >= oracleSettings.maxFailedAttemptsPerBlocker) {
		try {
			core.goalService.appendEvents(ctx, [{
				type: "oracle_failed",
				goalId: goalAtBlock.id,
				fingerprint,
				attempt: consult.failedAttempts,
				errorCode: consult.lastFailure?.errorCode ?? "provider",
				message: "failure limit reached; blocking with durable Oracle failure annotation",
				at: nowIso(),
			}]);
		} catch { /* best-effort annotation */ }
		return commitBlocked();
	}

	// Consult once.
	try {
		core.goalService.appendEvents(ctx, [{
			type: "oracle_started",
			goalId: goalAtBlock.id,
			fingerprint,
			provider: oracleSettings.provider ?? "(unresolved)",
			model: oracleSettings.model ?? "(unresolved)",
			thinkingLevel: oracleSettings.thinkingLevel,
			reason: reason.slice(0, 1000),
			at: nowIso(),
		}]);
	} catch { /* ledger append is best-effort for the started marker */ }

	const run = await runBlockerOracle({
		ctx,
		goal: goalAtBlock,
		reason,
		attemptedActions: attemptedActions.slice(0, 8),
		settings: oracleSettings as ResolvedGoalOracleSettings,
		recentEvidence: "",
	});

	if (!core.isFocusedOperationCurrent(focusToken)) {
		return core.focusedOperationCancelledResult("Blocker Oracle", focusToken);
	}

	if (!run.ok) {
		if (run.errorCode === "aborted") {
			try {
				core.goalService.appendEvents(ctx, [{
					type: "oracle_failed",
					goalId: goalAtBlock.id,
					fingerprint,
					attempt: consult.failedAttempts + 1,
					errorCode: "aborted",
					message: run.message.slice(0, 300),
					at: nowIso(),
				}]);
			} catch { /* best effort */ }
			return {
				content: [{ type: "text", text: "Oracle consultation was aborted; the goal remains active." }],
				details: goalDetails(goalAtBlock),
				terminate: false,
			};
		}
		try {
			core.goalService.appendEvents(ctx, [{
				type: "oracle_failed",
				goalId: goalAtBlock.id,
				fingerprint,
				attempt: consult.failedAttempts + 1,
				errorCode: run.errorCode,
				message: run.message.slice(0, 300),
				at: nowIso(),
			}]);
		} catch { /* best effort */ }
		const retryable = consult.failedAttempts + 1 < oracleSettings.maxFailedAttemptsPerBlocker;
		return {
			content: [{ type: "text", text: `Oracle consultation failed (${run.errorCode}): ${run.message.slice(0, 200)}${retryable ? " The goal remains active; try again or continue working." : ""}` }],
			details: goalDetails(goalAtBlock),
			terminate: false,
		};
	}

	// Persist bounded result + arm/remind per disposition.
	const advice = run.advice;
	const adviceId = armOracleAdvice(goalAtBlock.id, fingerprint, advice);
	const recommendedTitle = advice.alternatives[advice.recommendedIndex]?.title;
	try {
		core.goalService.appendEvents(ctx, [{
			type: "oracle_result",
			goalId: goalAtBlock.id,
			fingerprint,
			adviceId,
			disposition: advice.disposition,
			summary: advice.diagnosis.slice(0, 500),
			recommendedTitle: recommendedTitle?.slice(0, 200),
			at: nowIso(),
		}]);
	} catch { /* best effort */ }

	if (advice.disposition === "needs_human" || advice.disposition === "insufficient_context") {
		consumeOracleFollowupMarker(goalAtBlock.id);
		return commitBlocked();
	}

	return {
		content: [{ type: "text", text: renderActionableOracleAdvice(advice) }],
		details: goalDetails(goalAtBlock),
		terminate: false,
	};
}
