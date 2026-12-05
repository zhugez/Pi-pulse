import type { GoalSchedulerState } from "../goal-scheduler-state.ts";

export type GoalStatus = "active" | "paused" | "blocked" | "budget_limited" | "complete";
export type StopReason = "user" | "agent";
export type GoalEventKind = "checkpoint" | "stale";
/** Goal creation mode used by the /goal and /sisyphus commands. */
export type GoalMode = "goal" | "sisyphus";
export type GoalFocusReason = "created" | "selected" | "unfocused" | "resumed" | "completed" | "cleared" | "aborted" | "migrated";

export type TaskStatus = "pending" | "complete" | "skipped";

export interface GoalTask {
  id: string;
  title: string;
  status: TaskStatus;
  completedAt?: string;
  skippedAt?: string;
  evidence?: string;
  skipReason?: string;
  verificationContract?: string;
  lightweightSubtasks?: boolean;
  subtasks?: GoalTask[];
}

export interface GoalTaskList {
  tasks: GoalTask[];
  blockCompletion: boolean;
  proposedAt: string;
}

export interface GoalUsage {
	tokensUsed: number;
	activeSeconds: number;
}

export interface GoalRecord {
	id: string;
	objective: string;
	status: GoalStatus;
	autoContinue: boolean;
	usage: GoalUsage;
	sisyphus: boolean;
	createdAt: string;
	updatedAt: string;
	activePath?: string;
	archivedPath?: string;
	stopReason?: StopReason;
	// Set when the model reports the goal blocked. Cleared when the goal becomes active again.
	pauseReason?: string;
	pauseSuggestedAction?: string;
	skipAuditor?: boolean;
	/**
	 * Persisted monotonic mutation counter (follow-up Stage 4). Missing
	 * historical values normalize to zero. Cross-process writers compare the
	 * revision captured at reconciliation with the disk value under the
	 * per-goal lock; a mismatch is a typed conflict instead of a blind write.
	 */
	revision?: number;
	/** Optional token budget (whole tokens). When accounted usage reaches it, the runtime marks the goal budget_limited. */
	tokenBudget?: number;
	scheduler?: GoalSchedulerState;
	/**
	 * Execution focus: the id of the task (or subtask) the agent is working on.
	 * Optional for backward compatibility; normalized at load (only an existing
	 * pending task id is accepted; cleared on complete/skip/removal). Describes
	 * execution focus, not completion state — TaskStatus is unchanged.
	 */
	currentTaskId?: string;
	taskList?: GoalTaskList;
	/** Plain-text description of what verification evidence is required before completing this goal. */
	verificationContract?: string;
}

export interface GoalStateEntry {
	version: 3;
	goal: GoalRecord | null;
	/** E7: expandable tool-result detail line (e.g. full pause reason). */
	resultDetail?: string;
}

export interface GoalFocusEntry {
	version: 1;
	storageRoot?: string;
	focusedGoalId: string | null;
	reason: GoalFocusReason;
}

/**
 * Issue #30 v2 checkpoint details: a tiny structured trigger record. Never
 * contains objective text, task text, verification contracts, budget strings,
 * or policy text — the authoritative state is injected once per turn by
 * before_agent_start from goal storage.
 */
export interface GoalCheckpointDetailsV2 {
	version: 2;
	kind: "checkpoint";
	goalId: string;
	status: "active";
	revision: number;
	checkpointSeq: number;
	timestamp: number;
}

/** Pre-v2 event details (full objective persisted). Read-only legacy shape. */
export interface LegacyGoalEventDetails {
	kind: GoalEventKind;
	goalId: string;
	status?: GoalStatus;
	objective?: string;
	timestamp?: number;
	currentGoalId?: string | null;
	currentStatus?: GoalStatus | null;
	/** Legacy-read-only creation mode on historical event entries; no writer emits it today. */
	focus?: GoalMode;
}

/** Historical "stale" rewrite of a checkpoint that no longer matches the goal. */
export interface GoalStaleDetails {
	kind: "stale";
	goalId: string;
	currentGoalId?: string | null;
	currentStatus?: GoalStatus | null;
}

/** Everything that can appear in a persisted pi-goal-event entry's details. */
export interface GoalCheckpointDetailsV3 extends Omit<GoalCheckpointDetailsV2, "version"> {
	version: 3;
	generation: string;
	dispatchId: string;
}

export type GoalEventEntryDetails = GoalCheckpointDetailsV3 | GoalCheckpointDetailsV2 | LegacyGoalEventDetails | GoalStaleDetails;

/**
 * Legacy normalized renderer shape. Kept as the stable contract for
 * renderGoalEvent / registerMessageRenderer; v2 entries normalize into it.
 */
export type GoalEventDetails = LegacyGoalEventDetails;

export interface GoalCreationConfig {
	objective: string;
	autoContinue: boolean;
	sisyphus: boolean;
	taskList?: GoalTaskList;
	/** User-chosen per-draft auditor bypass, persisted on the created goal. */
	skipAuditor?: boolean;
}

export interface AssistantUsage {
	input?: number;
	output?: number;
}

export interface AssistantMessageLike {
	role?: string;
	stopReason?: string;
	usage?: AssistantUsage;
}
