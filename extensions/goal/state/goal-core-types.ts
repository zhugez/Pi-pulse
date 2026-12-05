import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GoalCommandId, GoalCommands } from "../goal-controls.ts";
import type { GoalCreationConfig, GoalFocusReason, GoalRecord, GoalStatus, StopReason } from "../goal-record.ts";
import type { GoalService } from "../goal-service.ts";
import type { GoalAccounting } from "../goal-accounting.ts";
import type { GoalScheduler } from "../goal-scheduler.ts";
import type { GoalRuntime } from "../goal-runtime.ts";
import type { GoalInterruption } from "../goal-interruption.ts";
import type { GoalAuditMessages } from "../goal-session-safety.ts";
import type { AuditorWidgetProgress, GoalWidgetComponent } from "../widgets/goal-widget.ts";
import type { AuditVerdict } from "../widgets/auditor-dashboard-model.ts";
import type { runGoalCompletionAuditor } from "../goal-auditor.ts";

/**
 * The shared mutable core of the goal extension. All state lives here; the
 * tools/commands/events/widget modules receive this core and operate on it.
 * `state.goal` mirrors the old `state` object: reading returns the focused
 * goal, assigning replaces it in the pool and updates the focus.
 */
export interface ActiveGoalAudit {
 controller: AbortController;
 phase: "running" | "awaiting-choice" | "settling" | "settled";
 cancel(reason: string): void;
}

export interface GoalCore {
	pi: ExtensionAPI;
	dependencies: { runCompletionAuditor?: typeof runGoalCompletionAuditor };
	state: { goal: GoalRecord | null };
	readonly goalsById: Map<string, GoalRecord>;
	readonly focusedGoalId: string | null;
	readonly focusRevision: number;
	sessionOwner: object | null;
	hasExplicitSessionFocus: boolean;
	runningGoalId: string | null;
	auditProgress: AuditorWidgetProgress | null;
	auditAnimationTimer: ReturnType<typeof setInterval> | null;
	activeAudit: ActiveGoalAudit | null;
	/** §15.4: finished audit result card shown briefly before the dashboard returns. */
	auditResult: { verdict: AuditVerdict; report: string; at: string } | null;
	setAuditResult(verdict: AuditVerdict, report: string): void;
	clearAuditResult(): void;
	goalModalDepth: number;
	enterGoalModal(): void;
	exitGoalModal(): void;
 invalidateSession(): void;
	goalWorkToolCalledThisTurn: boolean;
	tasksEnabled: boolean;
	debugMode: boolean;
	terminalInputUnsubscribe: (() => void) | null;
	goalWidgetComponentRef: { current: GoalWidgetComponent | null };
	goalService: GoalService;
	runtime: GoalRuntime;
	scheduler: GoalScheduler;
	interruption: GoalInterruption;
	invokeGoalCommand?: (id: GoalCommandId, args: string, ctx: ExtensionContext) => Promise<void>;
	loadedCommands?: GoalCommands;
	controlWarnings?: string[];
	auditMessages: GoalAuditMessages;
	accounting: GoalAccounting;

	assignFocusedGoalId(goalId: string | null): void;
	focusedOperationToken(goalId: string): { goalId: string; revision: number };
	isFocusedOperationCurrent(token: { goalId: string; revision: number }): boolean;
	focusedOperationCancelledResult(action: string, token: { goalId: string; revision: number }): AgentToolResult<unknown>;
	installGoalToolProfile(tasksEnabled: boolean): void;
	installDraftingToolProfile(): void;
	stopAuditAnimation(): void;
	abortAudit(ctx: ExtensionContext): void;
	clearContinuationTimer(): void;
	clearContinuationState(resetNetworkErrorBackoff?: boolean): void;
	clearActiveAccounting(): void;
	advanceTurnSeq(): void;
	currentTurnStoppedGoalId(): string | null;
	isActionableContinuationGoal(goalId: string | null | undefined): goalId is string;
	isStaleCheckpointBlockedToolCall(toolName: string): boolean;
	clearStoppedRuntimeState(): void;
	openGoals(): GoalRecord[];
	/** §10: toggle the unified dashboard between compact and expanded modes. */
	toggleDashboardExpanded(): void;
	/** §10: whether the unified dashboard is currently expanded. */
	isDashboardExpanded(): boolean;
	reconcileFocusedGoalFromDisk(ctx: ExtensionContext, opts?: { preserveMemoryUsage?: boolean }): boolean;
	appendFocusEntry(goalId: string | null, reason: GoalFocusReason): void;
	setFocusedGoalId(goalId: string | null, ctx: ExtensionContext, reason: GoalFocusReason, opts?: { recordLedger?: boolean }): void;
	updateFocusedGoal(next: GoalRecord, ctx: ExtensionContext, shouldPersist?: boolean): void;
	armFocusedContinuation(ctx: ExtensionContext): void;
	removeFocusedGoal(ctx: ExtensionContext, reason: GoalFocusReason): void;
	beginAccounting(): void;
	goalForDisplay(): GoalRecord | null;
	accountProgress(ctx: ExtensionContext, opts?: { completedTurnTokens?: number }): void;
	syncGoalPromptFromDisk(ctx: ExtensionContext): boolean;
	persist(ctx?: ExtensionContext): void;
	refreshGoalDisplayFromDisk(ctx: ExtensionContext): void;
	updateUI(ctx: ExtensionContext): void;
	clearGoalWidget(ctx: ExtensionContext): void;
	loadState(ctx: ExtensionContext): Promise<void>;
	setGoal(next: GoalRecord | null, ctx: ExtensionContext, shouldPersist?: boolean, focusReason?: GoalFocusReason): void;
	archiveCurrentGoal(ctx: ExtensionContext, reason: StopReason | undefined): GoalRecord | null;
	stopActiveGoal(status: Exclude<GoalStatus, "active">, reason: StopReason | undefined, ctx: ExtensionContext): void;
	pauseActiveGoal(ctx: ExtensionContext): void;
	/** §auditor-toggle: flip the focused goal's persisted per-goal skipAuditor and record the ledger event. */
	toggleGoalAuditor(ctx: ExtensionContext): void;
	queueContinuation(ctx: ExtensionContext, force?: boolean): void;
	flushGoalTransaction(ctx: ExtensionContext): void;
	replaceGoal(config: GoalCreationConfig, ctx: ExtensionContext, startNow?: boolean, verificationContract?: string, tokenBudget?: number): void;
	/** F5: bump the last-activity timestamp (called on real work events). */
	touchGoalActivity(): void;
	/** F5: detect a stalled active auto-continue goal; returns the [GOAL STALLED] steering note. */
	checkStall(ctx: ExtensionContext): string;
}
