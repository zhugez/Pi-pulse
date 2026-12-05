import { commandHint } from "../goal-controls.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { extractVerificationContract, sisyphusObjectiveSufficient } from "../goal-contract.ts";
import { detailedSummary, oneLineSummary } from "../goal-format.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { buildGoalListText, buildUnfocusedOpenGoalsSummary, goalSelectorLabel, otherOpenGoalCount } from "../goal-pool.ts";
import { clearGoalCommandMessage } from "../goal-policy.ts";
import { nowIso, type GoalMode, type GoalRecord } from "../goal-record.ts";
import { clearGoalDrafting, startGoalDrafting } from "../goal-drafting.ts";
import type { GoalCore } from "../goal-state.ts";

export async function chooseOpenGoal(core: GoalCore, ctx: ExtensionContext, title: string): Promise<GoalRecord | null> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (core.state.goal && core.state.goal.status !== "complete") return core.state.goal;
	const open = core.openGoals();
	if (open.length === 0) return null;
	if (open.length === 1) {
		const only = open[0];
		if (!only) return null;
		core.setFocusedGoalId(only.id, ctx, "selected");
		return core.state.goal;
	}
	if (!ctx.hasUI) {
		ctx.ui.notify(buildUnfocusedOpenGoalsSummary(open.length), "warning");
		return null;
	}
	const labels = open.map((item) => goalSelectorLabel(item, core.focusedGoalId));
	const byLabel = new Map(labels.map((label, index) => [label, open[index]?.id]));
	core.enterGoalModal();
	try {
		const selected = await ctx.ui.select(title, labels);
		const selectedId = selected ? byLabel.get(selected) : undefined;
		if (!selectedId) {
			ctx.ui.notify("Goal focus unchanged.", "info");
			return null;
		}
		core.setFocusedGoalId(selectedId, ctx, "selected");
		return core.state.goal;
	} finally {
		core.exitGoalModal();
	}
}

export async function focusGoalCommand(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	const open = core.openGoals();
	if (open.length === 0) {
		ctx.ui.notify(`No open goals. Use ${commandHint("goal", core.loadedCommands)} to draft one, or ${commandHint("goal-direct", core.loadedCommands)} <objective> to start immediately.`, "warning");
		return;
	}
	if (open.length === 1) {
		const only = open[0];
		if (!only) return;
		core.setFocusedGoalId(only.id, ctx, "selected");
		core.armFocusedContinuation(ctx);
		ctx.ui.notify(`Focused goal: ${oneLineSummary(only)}`, "info");
		return;
	}
	if (!ctx.hasUI) {
		ctx.ui.notify(buildGoalListText(core.goalsById, core.focusedGoalId), "info");
		return;
	}
	const labels = open.map((item) => goalSelectorLabel(item, core.focusedGoalId));
	const byLabel = new Map(labels.map((label, index) => [label, open[index]?.id]));
	core.enterGoalModal();
	try {
		const selected = await ctx.ui.select("Focus open goal", labels);
		const selectedId = selected ? byLabel.get(selected) : undefined;
		if (!selectedId) {
			ctx.ui.notify("Goal focus unchanged.", "info");
			return;
		}
		core.setFocusedGoalId(selectedId, ctx, "selected");
		core.armFocusedContinuation(ctx);
	} finally {
		core.exitGoalModal();
	}
	ctx.ui.notify(`Focused goal: ${oneLineSummary(core.state.goal)}`, "info");
}

export function unfocusGoalCommand(core: GoalCore, ctx: ExtensionContext): void {
	const runtimeGoalId = core.state.goal?.id ?? core.runningGoalId ?? core.runtime.getCheckpointGoalId();
	core.reconcileFocusedGoalFromDisk(ctx);
	const current = core.state.goal;
	const detachedGoalId = current?.id ?? runtimeGoalId;
	let wasBusy = false;
	try {
		wasBusy = !ctx.isIdle();
	} catch {}
	if (detachedGoalId && wasBusy) core.runtime.markTurnStopped(detachedGoalId);
	core.setFocusedGoalId(null, ctx, "unfocused", { recordLedger: false });
	core.runningGoalId = null;
	core.runtime.setCheckpoint(null);
	core.runtime.clearPostCompactReminder();
	core.activeAudit?.cancel("Goal cleared during completion audit.");
	if (detachedGoalId && wasBusy) {
		try {
			ctx.abort?.();
		} catch {}
	}
	if (!current) {
		const openCount = otherOpenGoalCount(core.goalsById, null);
		ctx.ui.notify(openCount > 0 ? buildUnfocusedOpenGoalsSummary(openCount) : detailedSummary(null, core.loadedCommands), "info");
		return;
	}
	ctx.ui.notify(`Goal unfocused for this session. It remains open in .pi/goals: ${current.id}`, "info");
}

export function handleDirectGoalSet(core: GoalCore, rawObjective: string, ctx: ExtensionContext, mode: GoalMode): void {
	const raw = rawObjective.trim();
	if (!raw) {
		const command = `${commandHint(mode === "sisyphus" ? "sisyphus-direct" : "goal-direct", core.loadedCommands)} <objective>`;
		ctx.ui.notify(`No objective provided. Use ${command}.`, "warning");
		return;
	}
	if (mode === "sisyphus" && !sisyphusObjectiveSufficient(raw)) {
		ctx.ui.notify(`A Sisyphus objective needs ordered steps with per-step done criteria. Use ${commandHint("sisyphus", core.loadedCommands)} for guided drafting, or provide numbered steps (1) ..., 2) ...) in the objective.`, "warning");
		return;
	}
	const settings = loadGoalSettings(ctx.cwd);
	const { objective, verificationContract } = settings.disableContracts ? { objective: raw, verificationContract: undefined } : extractVerificationContract(raw);
	clearGoalDrafting(core, ctx);
	core.clearContinuationState();
	core.clearActiveAccounting();
	core.replaceGoal({ objective, autoContinue: true, sisyphus: mode === "sisyphus" }, ctx, true, verificationContract);
}

export async function handleGoalPause(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (!core.state.goal) {
		if (otherOpenGoalCount(core.goalsById, null) > 0) {
			const selected = await chooseOpenGoal(core, ctx, "Pause which open goal?");
			if (!selected) return;
		} else {
			ctx.ui.notify("No goal is set.", "warning");
			return;
		}
	}
	const currentGoal = core.state.goal;
	if (!currentGoal) return;
	if (currentGoal.status === "complete") {
		ctx.ui.notify("Goal is complete.", "warning");
		return;
	}
	if (currentGoal.status === "paused") {
		ctx.ui.notify(`Goal is already paused. Use ${commandHint("goal-resume", core.loadedCommands)} to continue.`, "info");
		if (!ctx.isIdle()) ctx.abort?.();
		return;
	}
	core.interruption.reset();
	ctx.ui.setStatus("goal-interrupt", undefined);
	core.pauseActiveGoal(ctx);
	ctx.abort?.();
}

export async function handleGoalResume(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (!core.state.goal && otherOpenGoalCount(core.goalsById, null) > 0) {
		const selected = await chooseOpenGoal(core, ctx, "Resume or focus open goal");
		if (!selected) return;
	}
	if (!core.state.goal) { ctx.ui.notify("No goal is focused.", "warning"); return; }
	if (!core.scheduler.resume(ctx)) return;
	ctx.ui.notify("Goal resumed; autonomous allowance renewed.", "info");
	// Append ledger event for resumption
	try {
		core.goalService.appendEvents(ctx, [{
			type: "goal_resumed",
			goalId: core.state.goal.id,
			reason: "user",
			at: nowIso(),
		}]);
	} catch {
		// Ledger append failure should not crash resume
	}
}

export async function handleGoalClear(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (!core.state.goal && otherOpenGoalCount(core.goalsById, null) > 0) {
		const selected = await chooseOpenGoal(core, ctx, "Clear which open goal?");
		if (!selected) return;
	}
	if (!core.state.goal) {
		ctx.ui.notify(clearGoalCommandMessage({ archived: false }), "warning");
		return;
	}
	// Snapshot the selected goal id and focus revision before asking.
	const target = core.state.goal;
	const focusToken = core.focusedOperationToken(target.id);
	// Headless behavior is explicit: guidance without mutation. Clearing
	// requires an interactive confirmation (follow-up Stage 2).
	if (!ctx.hasUI) {
		ctx.ui.notify(`Run ${commandHint("goal-clear", core.loadedCommands)} in an interactive session to confirm clearing: ${oneLineSummary(target)}`, "warning");
		return;
	}
	const confirmed = await ctx.ui.confirm("Clear goal?", oneLineSummary(target));
	if (!confirmed) {
		ctx.ui.notify("Goal clear cancelled.", "info");
		return;
	}
	// Reconcile and validate the same focus token after confirmation, then
	// archive. Cancellation above changes no file, focus entry, ledger
	// entry, or runtime state.
	core.reconcileFocusedGoalFromDisk(ctx);
	if (!core.isFocusedOperationCurrent(focusToken) || !core.state.goal || core.state.goal.id !== target.id) {
		ctx.ui.notify("Goal changed while confirming; nothing was cleared.", "warning");
		return;
	}
	const archived = core.archiveCurrentGoal(ctx, "user");
	const didArchive = !!archived;
	core.setGoal(null, ctx, true, "cleared");
	const msg = clearGoalCommandMessage({ archived: didArchive });
	ctx.ui.notify(msg, didArchive ? "info" : "warning");
}

export async function runGoalTweak(core: GoalCore, replacement: string, ctx: ExtensionContext): Promise<void> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (!core.state.goal) {
		if (otherOpenGoalCount(core.goalsById, null) > 0) {
			const selected = await chooseOpenGoal(core, ctx, "Tweak which open goal?");
			if (!selected) return;
		} else {
			ctx.ui.notify(`No goal is set. Use ${commandHint("goal", core.loadedCommands)} to draft one, or ${commandHint("goal-direct", core.loadedCommands)} <objective> to create one immediately.`, "warning");
			return;
		}
	}
	const currentGoal = core.state.goal;
	if (!currentGoal) return;
	if (currentGoal.status === "complete") {
		ctx.ui.notify(`Goal is complete. Use ${commandHint("goal", core.loadedCommands)} to draft a new one, or ${commandHint("goal-direct", core.loadedCommands)} <objective> to create one immediately.`, "warning");
		return;
	}
	const trimmed = replacement.trim();
	if (!trimmed) {
		ctx.ui.notify(`Describe the requested change: ${commandHint("goal-tweak", core.loadedCommands)} <change>, for example remove the token budget`, "info");
		return;
	}
	const max = loadGoalSettings(ctx.cwd).objectiveMaxChars;
	if (trimmed.length > (max ?? 0)) {
		if (max !== undefined && max > 0) {
			ctx.ui.notify(`Requested change exceeds ${max} characters (${trimmed.length}).`, "warning");
			return;
		}
	}
	await startGoalDrafting(core, ctx, "tweak", trimmed, currentGoal);
}
