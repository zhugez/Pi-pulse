import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nowIso } from "../goal-record.ts";
import type { GoalCore } from "../goal-state.ts";
import type { GoalMutationOutcome } from "../goal-service.ts";

export function archiveDeferredCompletedGoal(core: GoalCore, ctx: ExtensionContext): void {
	// Archive a goal that was marked complete but whose archival was deferred
	// so the agent could see/recognize the audit result first.
	// This runs after the agent's turn ends — the agent has now seen the result.
	if (core.state.goal?.status === "complete" && !core.state.goal?.archivedPath) {
		const completedGoal = core.state.goal;
		let archiveResult: GoalMutationOutcome;
		try {
			archiveResult = core.goalService.apply(ctx, {
				reconcile: false,
				archive: true,
				commitFocused: false,
				mutate: () => completedGoal,
				ledger: (written) => [{
					type: "goal_completed",
					goalId: completedGoal.id,
					archivePath: written.archivedPath,
					at: nowIso(),
				}],
			});
		} catch (err) {
			// The archive write throws on failure (e.g. unwritable archived
			// directory); surface it as a typed outcome (follow-up Stage 3).
			archiveResult = { ok: false, message: err instanceof Error ? err.message : String(err) };
		}
		if (archiveResult.ok) {
			core.goalsById.delete(completedGoal.id);
			core.assignFocusedGoalId(null);
			core.appendFocusEntry(null, "completed");
			// §16.6: append the dedicated goal_archived event (the completion
			// transaction keeps goal_completed for compatibility) and emit the
			// real archive path.
			try {
				core.goalService.appendEvents(ctx, [{
					type: "goal_archived",
					goalId: completedGoal.id,
					archivePath: archiveResult.goal?.archivedPath ?? "",
					at: nowIso(),
				}]);
			} catch {
				// Best-effort; the archive itself already succeeded.
			}
			const path = archiveResult.goal?.archivedPath ?? "";
			ctx.ui.notify(path ? `Goal archived.\nFile: ${path}` : "Goal archived.", "info");
		} else {
			// §16.6 failure behavior: never claim success, keep the complete
			// record recoverable at its active path, and write a diagnostic
			// ledger event when possible.
			const remainingPath = completedGoal.activePath ?? "(unknown)";
			ctx.ui.notify(`Failed to archive completed goal: ${archiveResult.message}. The complete record remains at ${remainingPath}.`, "warning");
			try {
				core.goalService.appendEvents(ctx, [{
					type: "goal_archive_failed",
					goalId: completedGoal.id,
					message: archiveResult.message ?? "archive write failed",
					at: nowIso(),
				}]);
			} catch {
				// Diagnostic write is best-effort.
			}
		}
		core.updateUI(ctx);
	}
}
