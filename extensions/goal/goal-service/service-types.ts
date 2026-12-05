import type { GoalFocusReason, GoalRecord, GoalTask } from "../goal-record.ts";
import type { GoalLedgerEvent } from "../goal-ledger.ts";
import type { GoalFileContext } from "../storage/goal-files.ts";

/**
 * Session state access + runtime glue hooks that the GoalService needs.
 * The extension (`extensions/goal.ts`) wires these to its closure state so the
 * service stays the sole mutation boundary while the runtime effects
 * (continuation queue, accounting, nudge state, tools, UI) remain in the
 * extension's event handlers.
 */
export interface GoalDiagnostic {
	severity: "warning";
	source: "ledger" | "storage";
	goalId?: string;
	eventType?: string;
	message: string;
}

export interface GoalServiceRef {
	getFocused(): GoalRecord | null;
	/** Mirror of the `state.goal` setter: pool upsert + focus assignment. */
	setFocused(goal: GoalRecord | null): void;
	getPool(): Map<string, GoalRecord>;
	replacePool(pool: Map<string, GoalRecord>): void;
	getFocusedGoalId(): string | null;
	/** Assigns the session focus; bumps the focus revision when it changes. */
	assignFocusedGoalId(goalId: string | null): void;
	focusToken(goalId: string): { goalId: string; revision: number };
	isTokenCurrent(token: { goalId: string; revision: number }): boolean;
	appendFocusEntry(goalId: string | null, reason: GoalFocusReason): void;
	/** The focused goal vanished during reconciliation (external clear/archive/delete). */
	onFocusedGoalLost(lostGoalId: string | null, ctx: GoalServiceContext): void;
	/** A reconciled goal is now focused; clear continuation/accounting as its status requires. */
	onReconciled(goal: GoalRecord): void;
	/** The session focus changed; clear continuation/accounting/nudge state. */
	onFocusChanged(from: string | null, to: string | null): void;
	/** Observable diagnostic sink for non-fatal failures (ledger appends). */
	onDiagnostic(diagnostic: GoalDiagnostic): void;
}

export type GoalServiceContext = GoalFileContext;

export interface GoalMutationSpec {
	/** If provided, the focused goal id must equal this or the mutation is rejected. */
	expectedGoalId?: string | null;
	/** If provided, the token must still be current (same goal id + focus revision). */
	focusToken?: { goalId: string; revision: number };
	/** Skip the leading disk reconciliation (used when the caller already reconciled or must not). */
	reconcile?: boolean;
	/** Merge the authoritative objective body from disk before mutating. */
	refreshFromDisk?: boolean;
	/** Mutate a clone of the focused goal. May ignore its input to produce a fixed record. */
	mutate: (goal: GoalRecord) => GoalRecord;
	/** Ledger events appended best-effort AFTER the authoritative file write. */
	ledger?: GoalLedgerEvent[] | ((written: GoalRecord) => GoalLedgerEvent[]);
	/** Write the archived goal file instead of the active file (complete/clear/abort). */
	archive?: boolean;
	/** Commit the written record as the focused in-memory goal. Default true. */
	commitFocused?: boolean;
}

export interface GoalMutationResult {
	ok: true;
	goal: GoalRecord;
	previousGoalId: string | null;
	goalId: string | null;
	focusChanged: boolean;
}

export interface GoalMutationFailure {
	ok: false;
	message: string;
}

export type GoalMutationOutcome = GoalMutationResult | GoalMutationFailure;

/**
 * GoalService — the extension's sole mutation boundary for goal records.
 *
 * Ordered pipeline for every focused-goal mutation (mirrors TECH.md storage
 * section):
 *
 *   1. safe focused record reconciliation from disk;
 *   2. expected goal id + focus revision check;
 *   3. mutation on a clone;
 *   4. active-file write (or archival for complete/clear/abort);
 *   5. ledger append best effort;
 *   6. in-memory pool/focus commit;
 *   7. runtime/UI effects (returned and signalled through the ref hooks).
 *
 * If the active-file write fails it throws, so memory/ledger/focus/archive are
 * never committed. A failed ledger append after the authoritative write keeps
 * the successful state transition and reports diagnostics via the hook, matching
 * the current best-effort ledger semantics.
 */
export interface GoalTaskUpdateSpec {
	/** If provided, the token must still be current (same goal id + focus revision). */
	focusToken?: { goalId: string; revision: number };
	/** The task to update, loaded fresh from the disk record. */
	taskId: string;
	/** Optional transition validation against the FRESH task; a failure aborts with a typed message. */
	validate?(task: GoalTask): { ok: true } | { ok: false; message: string };
	/** Transform the FRESH task. A failure aborts; only this task's path changes. */
	update(task: GoalTask): GoalTask | { ok: false; message: string };
	/**
	 * §8.1: explicit execution focus — set the persisted currentTaskId to this
	 * task id (start). Replaces any previous current task. Otherwise focus is
	 * cleared automatically when the updated task becomes terminal
	 * (complete/skipped) and was the current task (§8.2/§8.3).
	 */
	setCurrentTaskId?: string;
	/** Ledger events appended best-effort AFTER the authoritative file write. */
	ledger?(written: GoalRecord, updatedTask: GoalTask): GoalLedgerEvent[];
}

export type GoalTaskUpdateOutcome = { ok: true; goal: GoalRecord; task: GoalTask } | { ok: false; message: string };

/**
 * §8 execution-focus resolution for a task update: an explicit start sets the
 * currentTaskId (replacing any previous); otherwise completing or skipping the
 * current task clears it; otherwise focus is untouched.
 */
export function resolveUpdatedCurrentTaskId(spec: GoalTaskUpdateSpec, current: string | undefined, updatedTask: GoalTask): string | undefined {
	if (spec.setCurrentTaskId !== undefined) return spec.setCurrentTaskId;
	const terminal = updatedTask.status === "complete" || updatedTask.status === "skipped";
	if (terminal && current === spec.taskId) return undefined;
	return current;
}
