import { GoalInterruption } from "./goal-interruption.ts";
import * as path from "node:path";
import { goalStorageContext } from "./storage/goal-root.ts";
import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { FOCUS_ENTRY, STATE_ENTRY, GOAL_EVENT_ENTRY, goalDetails } from "./goal-format.ts";
import { loadGoalSettings } from "./goal-settings.ts";
import {
	ALL_REGISTERED_GOAL_TOOLS,
	DRAFTING_GOAL_TOOLS,
	applicableGoalTools,
} from "./goal-tool-names.ts";
import {
	asRecord,
	cloneGoal,
	createGoal,
	goalFocusDetails,
	normalizeGoalFocusEntry,
	normalizeGoalRecord,
	nowIso,
	type GoalCreationConfig,
	type GoalEventDetails,
	type GoalFocusEntry,
	type GoalFocusReason,
	type GoalRecord,
	type GoalStatus,
	type StopReason,
} from "./goal-record.ts";
import {
	mergeGoalPromptFromDisk,
	readActiveGoalPoolAsync,
	sanitizeGoalPaths,
} from "./storage/goal-files.ts";
import { GoalService } from "./goal-service.ts";
import { GoalAccounting } from "./goal-accounting.ts";
import { newGoalScheduler } from "./goal-scheduler-state.ts";
import { GoalScheduler } from "./goal-scheduler.ts";
import { GoalRuntime } from "./goal-runtime.ts";
import { GoalAuditMessages } from "./goal-session-safety.ts";
import {
	focusedGoalFromPool,
	openGoalsFromPool,
	resolveSessionFocus,
} from "./goal-pool.ts";
import { buildGoalRunningNotification } from "./widgets/goal-notifications.ts";
import { type GoalWidgetComponent, liveDisplayGoal } from "./widgets/goal-widget.ts";
import type { AuditVerdict } from "./widgets/auditor-dashboard-model.ts";
import { runGoalCompletionAuditor } from "./goal-auditor.ts";
import type { ActiveGoalAudit, GoalCore } from "./state/goal-core-types.ts";
import { applyGoalBudget } from "./state/goal-budget.ts";
import { createGoalStallMonitor } from "./state/goal-stall.ts";
import { createGoalUi } from "./state/goal-ui.ts";
export type { ActiveGoalAudit, GoalCore };

function installTools(pi: ExtensionAPI, names: readonly string[]): void {
	const before = pi.getActiveTools();
	const next = new Set(before);
	for (const name of ALL_REGISTERED_GOAL_TOOLS) next.delete(name);
	for (const name of names) next.add(name);
	const sorted = [...next].sort();
	const prior = before.toSorted();
	if (sorted.length !== prior.length || sorted.some((name, i) => name !== prior[i])) pi.setActiveTools([...next]);
}

function branchFocus(ctx: ExtensionContext, entries: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>, focusStorageRoot: string | undefined) {
	let focusEntry: GoalFocusEntry | null = null;
	let legacyGoal: GoalRecord | null = null;
	let legacyStateSeen = false;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type !== "custom") continue;
		if (!focusEntry && entry.customType === FOCUS_ENTRY) {
			focusEntry = normalizeGoalFocusEntry(entry.data);
		}
		if (!legacyStateSeen && entry.customType === STATE_ENTRY) {
			legacyGoal = normalizeGoalRecord(asRecord(entry.data)?.goal);
			legacyStateSeen = true;
		}
		if (focusEntry && legacyStateSeen) break;
	}
	if (legacyGoal && legacyGoal.status !== "complete") {
		legacyGoal = sanitizeGoalPaths(ctx, mergeGoalPromptFromDisk(ctx, legacyGoal));
	}
	const defaultRoot = path.resolve(ctx.cwd, ".pi/goals");
	if (focusEntry && (focusEntry.storageRoot ?? defaultRoot) !== focusStorageRoot) {
		focusEntry = { ...focusEntry, focusedGoalId: null };
		legacyGoal = null;
	}
	if (focusStorageRoot !== defaultRoot) legacyGoal = null;
	return { focusEntry, legacyGoal };
}

/**
 * §auditor-toggle: flip the focused goal's independent-auditor setting.
 * Persisted per-goal (revision-safe via core.goalService.apply), recorded as an
 * auditor_toggled ledger event, reflected in the dashboard, and announced.
 * Inert when no goal is focused or the goal is complete; the widget's
 * modal-depth guard keeps it inert while a goal modal is open.
 */
function toggleGoalAuditor(core: GoalCore, ctx: ExtensionContext): void {
	if (!core.state.goal) {
		ctx.ui.notify("No focused goal to toggle the auditor for.", "info");
		return;
	}
	if (core.state.goal.status === "complete") {
		ctx.ui.notify("This goal is complete; the auditor no longer applies.", "info");
		return;
	}
	const nextEnabled = core.state.goal.skipAuditor === true;
	const result = core.goalService.apply(ctx, {
		reconcile: false,
		refreshFromDisk: true,
		mutate: (g) => ({ ...g, skipAuditor: g.skipAuditor === true ? undefined : true, updatedAt: nowIso() }),
		ledger: (written) => [{ type: "auditor_toggled" as const, goalId: written.id, enabled: nextEnabled, at: written.updatedAt }],
	});
	if (!result.ok) {
		ctx.ui.notify("Could not toggle the auditor: " + result.message, "error");
		return;
	}
	core.goalService.flushTurn(ctx); // P1-3: user-visible setting change persists now, not at turn end
	core.updateUI(ctx);
	ctx.ui.notify(nextEnabled ? "Auditor enabled for this goal." : "Auditor disabled for this goal.", "info");
}

function replaceGoal(core: GoalCore, config: GoalCreationConfig, ctx: ExtensionContext, startNow = true, verificationContract?: string, tokenBudget?: number): void {
	const goal = createGoal(config);
	goal.scheduler = newGoalScheduler(ctx.sessionManager.getSessionId());
	if (verificationContract) goal.verificationContract = verificationContract;
	if (config.taskList) goal.taskList = config.taskList;
	if (typeof tokenBudget === "number" && tokenBudget > 0) goal.tokenBudget = Math.floor(tokenBudget);
	const result = core.goalService.create(ctx, {
		goal,
	ledger: [
		{
			type: "goal_created",
			goalId: goal.id,
			objective: goal.objective,
			sisyphus: goal.sisyphus,
			autoContinue: goal.autoContinue,
			at: goal.createdAt,
		},
		...(goal.taskList ? [{
			type: "task_list_set" as const,
			goalId: goal.id,
			taskCount: goal.taskList.tasks.length,
			blockCompletion: goal.taskList.blockCompletion,
			at: goal.createdAt,
		}] : []),
	],
	});
	if (result.focusChanged) core.appendFocusEntry(result.goalId, "created");
	core.beginAccounting();
	ctx.ui.notify(`${buildGoalRunningNotification(config)}\nBudget: ${goal.tokenBudget === undefined ? "none" : `${goal.tokenBudget} tokens`}`, "info");
	if (startNow && core.state.goal?.autoContinue) core.scheduler.kickoff(ctx);
}

function accountingBlocked(core: GoalCore): boolean {
	return core.scheduler.isDenied() || (!!core.runningGoalId && core.runningGoalId !== core.state.goal?.id);
}

function beginAccounting(core: GoalCore): void {
	if (accountingBlocked(core) || core.scheduler.isWaiting() || core.interruption.isHeld() || core.state.goal?.status !== "active") {
		core.clearActiveAccounting();
		return;
	}
	core.accounting.begin(core.state.goal.id);
}

function accountProgress(core: GoalCore, budgetWarningsFired: Set<string>, ctx: ExtensionContext, completedTurnTokens?: number): void {
	if (accountingBlocked(core)) return core.clearActiveAccounting();
	const { state, accounting, goalService, runtime, updateUI } = core;
	// Completed goals are pending archival at turn_end.
	if (state.goal?.activePath && state.goal.status !== "complete" && !core.reconcileFocusedGoalFromDisk(ctx, { preserveMemoryUsage: true })) return;
	if (state.goal?.status !== "active" || !accounting.isActiveFor(state.goal.id)) return core.beginAccounting();

	const { tokens, seconds } = accounting.charge({ completedTurnTokens });
	if (tokens === 0 && seconds === 0) return;

	const next = cloneGoal(state.goal);
	next.usage.tokensUsed += tokens;
	next.usage.activeSeconds += seconds;
	next.updatedAt = nowIso();
	state.goal = next;
	core.persist(ctx);
	applyGoalBudget(ctx, state.goal, { goalService, runtime, accounting, budgetWarningsFired, loadedCommands: core.loadedCommands, updateUI });
}

export function createGoalCore(
	pi: ExtensionAPI,
	dependencies: { runCompletionAuditor?: typeof runGoalCompletionAuditor } = {},
): GoalCore {
	let goalsById = new Map<string, GoalRecord>();
	let focusedGoalId: string | null = null;
	let focusRevision = 0;

	function assignFocusedGoalId(next: string | null): void {
		if (focusedGoalId !== next) {
   focusRevision += 1;
   core.activeAudit?.cancel("Goal focus changed during completion audit.");
  }
		focusedGoalId = next;
  if (profileInitialized && !draftingProfile) installGoalToolProfile(core.tasksEnabled);
	}

	function focusedOperationToken(goalId: string): { goalId: string; revision: number } {
		return { goalId, revision: focusRevision };
	}

	function isFocusedOperationCurrent(token: { goalId: string; revision: number }): boolean {
		return focusedGoalId === token.goalId && focusRevision === token.revision;
	}

	function focusedOperationCancelledResult(action: string, token: { goalId: string; revision: number }) {
		return {
			content: [{
				type: "text" as const,
				text: `${action} cancelled because goal ${token.goalId} is no longer focused in this session. The shared goal was not modified.`,
			}],
			details: goalDetails(state.goal),
			terminate: true,
		};
	}

	const state = {
		get goal(): GoalRecord | null {
			return focusedGoalFromPool(goalsById, focusedGoalId);
		},
		set goal(next: GoalRecord | null) {
			if (next) {
				goalsById.set(next.id, next);
				assignFocusedGoalId(next.id);
				return;
			}
			if (focusedGoalId) goalsById.delete(focusedGoalId);
			assignFocusedGoalId(null);
		},
	};

	/**
	 * Sole mutation boundary for goal records. All goal-file writes, ledger
	 * appends, and ordered write→ledger→memory commits route through this
	 * service; handlers keep validation and runtime/UI effects.
	 */
	const goalService = new GoalService({
		getFocused: () => state.goal,
		setFocused: (goal) => {
			state.goal = goal;
		},
		getPool: () => goalsById,
		replacePool: (pool) => {
			goalsById = pool;
		},
		getFocusedGoalId: () => focusedGoalId,
		assignFocusedGoalId,
		focusToken: focusedOperationToken,
		isTokenCurrent: isFocusedOperationCurrent,
		appendFocusEntry,
		onFocusedGoalLost: (lostGoalId, ctx) => {
			clearStoppedRuntimeState();
			updateUI(ctx as unknown as ExtensionContext);
		},
		onReconciled: (goal) => {
			if (goal.status !== "active" || !goal.autoContinue) clearContinuationState();
			if (goal.status !== "active") clearActiveAccounting();
		},
		onFocusChanged: clearStoppedRuntimeState,
		onDiagnostic: (diagnostic) => {
			// Non-fatal failure sink: ledger appends must never roll back the
			// authoritative state write, but they stay observable.
			console.warn(`[pi-goal] ${diagnostic.source} diagnostic: ${diagnostic.message}`);
		},
	});

	let auditResultClearTimer: ReturnType<typeof setTimeout> | null = null;

	function setAuditResult(verdict: AuditVerdict, report: string): void {
		const result = { verdict, report, at: nowIso() };
		core.auditResult = result;
		if (auditResultClearTimer) clearTimeout(auditResultClearTimer);
		// Short-lived foreground display (§2.5): the card is visible while the
		// user reads it, then the normal dashboard returns automatically.
		auditResultClearTimer = setTimeout(() => {
			if (core.auditResult !== result) return;
			core.auditResult = null;
			auditResultClearTimer = null;
			goalWidgetComponentRef.current?.invalidate();
		}, 6000);
		auditResultClearTimer.unref?.();
		goalWidgetComponentRef.current?.invalidate();
	}

	function clearAuditResult(): void {
		if (auditResultClearTimer) clearTimeout(auditResultClearTimer);
		auditResultClearTimer = null;
		core.auditResult = null;
	}

 function invalidateSession(): void {
  focusRevision += 1;
  core.activeAudit?.cancel("Session replaced or shut down during completion audit.");
 }

	// §10: unified dashboard expansion state (compact vs expanded task view),
	// owned by the core so it survives host-side widget re-instantiation.
	let dashboardExpanded = false;

	let scheduler: GoalScheduler;
	let interruption: GoalInterruption;
	const runtime = new GoalRuntime({
		authorize: ctx => scheduler.claim(ctx),
		recover: ctx => scheduler.recover(ctx),
		dispatchFailed: ctx => scheduler.failedDispatch(ctx),
		sendFollowUp: (content, details) => {
			pi.sendMessage<GoalEventDetails>(
				{
					customType: GOAL_EVENT_ENTRY,
					content,
					display: false,
					details: details as unknown as GoalEventDetails,
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		},
		getGoal: () => state.goal,
		isActionable: isActionableContinuationGoal,
	});
	const accounting = new GoalAccounting();

	let profileInitialized = false;
	let draftingProfile = false;

	function installGoalToolProfile(enabled: boolean): void {
		profileInitialized = true;
		draftingProfile = false;
		try {
			installTools(pi, applicableGoalTools(state.goal, enabled));
			core.tasksEnabled = enabled;
		} catch (err) {
			console.error("[pi-goal] installGoalToolProfile error:", err instanceof Error ? err.message : String(err));
		}
	}

	function installDraftingToolProfile(): void {
		draftingProfile = true;
		try {
			installTools(pi, DRAFTING_GOAL_TOOLS);
		} catch (err) {
			console.error("[pi-goal] installDraftingToolProfile error:", err instanceof Error ? err.message : String(err));
		}
	}

	function stopAuditAnimation(): void {
		if (core.auditAnimationTimer) {
			clearInterval(core.auditAnimationTimer);
			core.auditAnimationTimer = null;
		}
	}

	function abortAudit(_ctx: ExtensionContext): void {
  if (!core.activeAudit || core.activeAudit.phase !== "running") return;
  core.activeAudit.phase = "awaiting-choice";
  core.activeAudit.controller.abort();
  stopAuditAnimation();
  core.auditProgress = null;
  goalWidgetComponentRef.current?.invalidate();
 }

	function clearContinuationTimer(): void {
		runtime.clearContinuationTimer();
	}

	function clearContinuationState(resetNetworkErrorBackoff = true): void {
		scheduler?.cancelTimer();
		runtime.clearContinuationState(resetNetworkErrorBackoff);
	}

	function clearActiveAccounting(): void {
		accounting.clear();
	}

	function advanceTurnSeq(): void {
		runtime.advanceTurn();
	}

	function currentTurnStoppedGoalId(): string | null {
		return runtime.currentTurnStoppedGoalId();
	}

	function isActionableContinuationGoal(goalId: string | null | undefined): goalId is string {
		return !!goalId && state.goal?.id === goalId && state.goal.status === "active" && state.goal.autoContinue && !interruption?.isHeld(goalId);
	}

	function isStaleCheckpointBlockedToolCall(toolName: string): boolean {
		return runtime.isStaleCheckpointBlocked(toolName);
	}

	function clearStoppedRuntimeState(): void {
		clearContinuationState();
		clearActiveAccounting();
	}

	function openGoals(): GoalRecord[] {
		return openGoalsFromPool(goalsById);
	}

	function reconcileFocusedGoalFromDisk(ctx: ExtensionContext, opts: { preserveMemoryUsage?: boolean } = {}): boolean {
		return goalService.reconcileFocused(ctx, opts);
	}

	let focusStorageRoot: string | undefined;
	let externalFocusRoot = false;
	function appendFocusEntry(goalId: string | null, reason: GoalFocusReason): void {
		core.hasExplicitSessionFocus = true;
		pi.appendEntry(FOCUS_ENTRY, { ...goalFocusDetails(goalId, reason), ...(externalFocusRoot ? { storageRoot: focusStorageRoot } : {}) });
	}

	function setFocusedGoalId(
		goalId: string | null,
		ctx: ExtensionContext,
		reason: GoalFocusReason,
		opts: { recordLedger?: boolean } = {},
	): void {
		const previousGoalId = focusedGoalId;
		if (previousGoalId !== goalId) {
			interruption.reset();
			if (ctx.hasUI) ctx.ui.setStatus("goal-interrupt", undefined);
			scheduler.takeover(ctx);
			goalService.flushTurn(ctx);
		}
		assignFocusedGoalId(goalId && goalsById.has(goalId) ? goalId : null);
		if (previousGoalId !== focusedGoalId) clearStoppedRuntimeState();
		appendFocusEntry(focusedGoalId, reason);
		// Append ledger event for focus changes
		try {
			if (opts.recordLedger !== false && focusedGoalId) {
				goalService.appendEvents(ctx, [{ type: "goal_focused", goalId: focusedGoalId, reason, at: nowIso() }]);
			} else if (opts.recordLedger !== false && previousGoalId) {
				goalService.appendEvents(ctx, [{ type: "goal_unfocused", reason, at: nowIso() }]);
			}
		} catch {
			// Ledger append failure should not crash focus change
		}
		updateUI(ctx);
	}

	function updateFocusedGoal(next: GoalRecord, ctx: ExtensionContext, shouldPersist = true): void {
		goalsById.set(next.id, next);
		assignFocusedGoalId(next.id);
		if (shouldPersist) persist(ctx);
		updateUI(ctx);
	}

	function armFocusedContinuation(ctx: ExtensionContext): void {
		core.beginAccounting();
		if (state.goal?.status === "active" && state.goal.autoContinue) queueContinuation(ctx, true);
	}

	function removeFocusedGoal(ctx: ExtensionContext, reason: GoalFocusReason): void {
		goalService.flushTurn(ctx); // P1-3: persist pending mutations before the goal leaves the session
		if (focusedGoalId) goalsById.delete(focusedGoalId);
		assignFocusedGoalId(null);
		clearStoppedRuntimeState();
		appendFocusEntry(null, reason);
		updateUI(ctx);
	}

	function syncGoalPromptFromDisk(ctx: ExtensionContext): boolean {
		if (!state.goal || state.goal.status === "complete") return false;
		const previousObjective = state.goal.objective;
		state.goal = mergeGoalPromptFromDisk(ctx, state.goal);
		return state.goal.objective !== previousObjective;
	}

	function persist(ctx?: ExtensionContext): void {
		if (ctx) {
			goalService.persist(ctx);
		} else {
			const current = state.goal;
			if (current) state.goal = { ...current, updatedAt: nowIso() };
		}
		if (ctx) updateUI(ctx);
	}

	function refreshGoalDisplayFromDisk(ctx: ExtensionContext): void {
		if (!state.goal || state.goal.status === "complete") return;
		if (syncGoalPromptFromDisk(ctx)) {
			state.goal = { ...state.goal, updatedAt: nowIso() };
		}
		updateUI(ctx);
	}

	const goalWidgetComponentRef: { current: GoalWidgetComponent | null } = { current: null };
	const stall = createGoalStallMonitor(() => state.goal, goalService);
	const { touchGoalActivity, checkStall } = stall;
	const budgetWarningsFired = new Set<string>(); // "goalId:budget:threshold"
	const goalForDisplay = () => liveDisplayGoal(state.goal, accounting);
	const { updateUI, clearGoalWidget } = createGoalUi({
		getGoal: () => state.goal,
		getPool: () => goalsById,
		isInterruptionHeld: () => interruption.isHeld(),
		goalForDisplay,
		getAuditProgress: () => core.auditProgress,
		getDebugMode: () => core.debugMode,
		getStalled: () => stall.isStalled(),
		getExpanded: () => dashboardExpanded,
		getAuditResult: () => core.auditResult,
		getLoadedCommands: () => core.loadedCommands,
		componentRef: goalWidgetComponentRef,
	});

	async function loadState(ctx: ExtensionContext): Promise<void> {
  const revision = ++focusRevision;
  const storage = goalStorageContext(ctx);
  const entries = ctx.sessionManager.getBranch();
  const settings = loadGoalSettings(storage.cwd);
  const pool = await readActiveGoalPoolAsync(storage);
  if (revision !== focusRevision) return;
  // The host may invalidate a context while disk I/O is pending.
  ctx.sessionManager.getSessionId?.();
  focusStorageRoot = storage.goalStorageRoot;
  externalFocusRoot = focusStorageRoot !== path.resolve(storage.cwd, ".pi/goals");
  goalsById = pool;
		core.tasksEnabled = !loadGoalSettings(ctx.cwd).disableTasks;
		assignFocusedGoalId(null);
		core.hasExplicitSessionFocus = false;
		const { focusEntry, legacyGoal } = branchFocus(ctx, entries, focusStorageRoot);
		core.hasExplicitSessionFocus = focusEntry !== null;
		assignFocusedGoalId(resolveSessionFocus({ pool: goalsById, focusEntry, legacyGoal, autoSelectSingleGoal: settings.autoSelectSingleGoal }));
		if (!focusEntry && focusedGoalId) {
			try {
				appendFocusEntry(focusedGoalId, legacyGoal?.id === focusedGoalId ? "migrated" : "selected");
			} catch {}
		}
		for (const [id, current] of goalsById) {
			if (current.status === "complete") {
				goalsById.delete(id);
			}
		}
		clearStoppedRuntimeState();
		core.runningGoalId = null;
		updateUI(ctx);
	}

	function setGoal(next: GoalRecord | null, ctx: ExtensionContext, shouldPersist = true, focusReason?: GoalFocusReason): void {
		const previousGoalId = state.goal?.id ?? null;
		state.goal = next;
		const focusChanged = previousGoalId !== focusedGoalId;
		if (focusChanged) clearStoppedRuntimeState();
		if (focusReason && focusChanged) appendFocusEntry(focusedGoalId, focusReason);
		if (state.goal?.status !== "active" || !state.goal.autoContinue) {
			clearContinuationState();
		}
		if (!state.goal || state.goal.status === "paused" || state.goal.status === "complete") {
			clearActiveAccounting();
		}
		if (shouldPersist) persist(ctx);
		updateUI(ctx);
	}

	function archiveCurrentGoal(ctx: ExtensionContext, reason: StopReason | undefined): GoalRecord | null {
		if (!state.goal) return null;
		const result = goalService.apply(ctx, {
			reconcile: false,
			refreshFromDisk: true,
			archive: true,
			commitFocused: false,
			mutate: (g) => {
				const status = g.status === "complete" ? "complete" : "paused";
				return { ...g, status, stopReason: reason };
			},
		});
		return result.ok ? result.goal : null;
	}

	function stopActiveGoal(status: Exclude<GoalStatus, "active">, reason: StopReason | undefined, ctx: ExtensionContext): void {
		if (!state.goal) return;
		const result = goalService.apply(ctx, {
			reconcile: false,
			refreshFromDisk: true,
			mutate: (g) => ({ ...g, status, stopReason: reason, updatedAt: nowIso() }),
			ledger: (written) => status === "paused"
				? [{
					type: "goal_paused",
					goalId: written.id,
					reason: reason ?? "unknown",
					suggestedAction: written.pauseSuggestedAction,
					status,
					at: written.updatedAt,
				}]
				: [],
		});
		if (result.ok) {
			// setGoal() glue: a stopped goal can no longer queue continuations or
			// accrue time, and the UI must reflect the new status immediately.
			clearContinuationState();
			clearActiveAccounting();
			goalService.flushTurn(ctx); // P1-3: user-visible status change persists now, not at turn end
			updateUI(ctx);
		}
	}

	function pauseActiveGoal(ctx: ExtensionContext): void {
		if (state.goal?.status !== "active") return;
		// User-initiated pause (Esc / aborted turn). Clear any stale agent pause reason.
		state.goal = { ...state.goal, autoContinue: false, pauseReason: undefined, pauseSuggestedAction: undefined };
		stopActiveGoal("paused", "user", ctx);
		ctx.ui.notify("Goal paused.", "info");
	}

	function flushGoalTransaction(ctx: ExtensionContext): void {
		goalService.flushTurn(ctx);
	}

	function queueContinuation(ctx: ExtensionContext, force = false): void {
		void force;
		scheduler.schedule(ctx);
	}

	function enterGoalModal(): void {
		core.goalModalDepth++;
	}

	function exitGoalModal(): void {
		core.goalModalDepth = Math.max(0, core.goalModalDepth - 1);
	}

	const core: GoalCore = {
		pi,
		dependencies,
		state,
		sessionOwner: null,
		get goalsById() {
			return goalsById;
		},
		get focusedGoalId() {
			return focusedGoalId;
		},
		get focusRevision() {
			return focusRevision;
		},
		hasExplicitSessionFocus: false,
		runningGoalId: null,
		terminalInputUnsubscribe: null,
		auditProgress: null,
		auditAnimationTimer: null,
		auditResult: null,
		activeAudit: null,
		goalModalDepth: 0,
		goalWorkToolCalledThisTurn: false,
		tasksEnabled: true,
		debugMode: false,
		setAuditResult,
		clearAuditResult,
		invalidateSession,
		toggleDashboardExpanded() {
			dashboardExpanded = !dashboardExpanded;
			goalWidgetComponentRef.current?.invalidate();
		},
		isDashboardExpanded() {
			return dashboardExpanded;
		},
		goalWidgetComponentRef,
		goalService,
		runtime,
		get scheduler() { return scheduler; },
		get interruption() { return interruption; },
		auditMessages: new GoalAuditMessages(),
		accounting,
		assignFocusedGoalId,
		focusedOperationToken,
		isFocusedOperationCurrent,
		focusedOperationCancelledResult,
		installGoalToolProfile,
		installDraftingToolProfile,
		stopAuditAnimation,
		abortAudit,
		clearContinuationTimer,
		clearContinuationState,
		clearActiveAccounting,
		advanceTurnSeq,
		currentTurnStoppedGoalId,
		isActionableContinuationGoal,
		isStaleCheckpointBlockedToolCall,
		clearStoppedRuntimeState,
		enterGoalModal,
		exitGoalModal,
		openGoals,
		reconcileFocusedGoalFromDisk,
		appendFocusEntry,
		setFocusedGoalId,
		updateFocusedGoal,
		armFocusedContinuation,
		removeFocusedGoal,
		beginAccounting: () => beginAccounting(core),
		goalForDisplay,
		accountProgress: (ctx, opts) => accountProgress(core, budgetWarningsFired, ctx, opts?.completedTurnTokens),
		syncGoalPromptFromDisk,
		persist,
		refreshGoalDisplayFromDisk,
		updateUI,
		clearGoalWidget,
		loadState,
		setGoal,
		archiveCurrentGoal,
		stopActiveGoal,
		pauseActiveGoal,
		toggleGoalAuditor: ctx => toggleGoalAuditor(core, ctx),
		queueContinuation,
		flushGoalTransaction,
		touchGoalActivity,
		checkStall,
		replaceGoal: (...args) => replaceGoal(core, ...args),
	};
	interruption = new GoalInterruption(core);
	scheduler = new GoalScheduler(core);
	return core;
}
