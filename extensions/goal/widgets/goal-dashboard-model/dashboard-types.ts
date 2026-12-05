import type { GoalActivityItem } from "../../goal-activity.ts";
import type { GoalCommands } from "../../goal-controls.ts";
import type { GoalLedgerEvent } from "../../goal-ledger.ts";

// ---------------------------------------------------------------------------
// Types (plan §6)
// ---------------------------------------------------------------------------

export type DashboardStatusCode = "running" | "idle" | "paused" | "blocked" | "budget_limited" | "complete";

export interface GoalDashboardModel {
	scheduling: string[];
	idlePacing?: string;
	goalId: string;
	title: string;

	status: {
		code: DashboardStatusCode;
		label: string;
		/** Footer-status label (goal-core statusLabel), e.g. `running`, `paused (agent)`. */
		footerLabel: string;
		reason?: string;
		suggestedAction?: string;
	};

	focused: boolean;
	/** §auditor-toggle: whether the independent completion auditor is enabled for this goal (derived from the goal's persisted skipAuditor; undefined = on). */
	auditorEnabled: boolean;
	filePath?: string;

	usage: {
		activeSeconds: number;
		tokens: number;
		/** Footer-style usage content, e.g. `49h49m36s 19M` (empty when unused). */
		footerBits: string;
	};

	budget?: {
		used: number;
		total: number;
		percentage: number;
		remaining: number;
	};

	taskProgress?: {
		completed: number;
		total: number;
		percentage: number;
	};

	taskTree: DashboardTaskNode[];

	currentTask?: {
		id: string;
		title: string;
		depth: number;
		completedSubtasks: number;
		totalSubtasks: number;
		subtaskPercentage: number;
		verificationContract?: string;
		evidence?: string;
		/**
		 * True when no valid persisted currentTaskId existed and the current
		 * task was inferred from the first pending task for display only —
		 * never persisted (§7.4).
		 */
		inferred?: boolean;
	};

	goalVerificationContract?: string;
	otherOpenGoals: number;
	recentActivity: GoalActivityItem[];
}

export interface DashboardTaskNode {
	id: string;
	title: string;
	status: "pending" | "complete" | "skipped";
	depth: number;
	isCurrent: boolean;
	verificationContract?: string;
	evidence?: string;
	/** Completion timestamp (when status is complete) — the scroll anchor (§9.6). */
	completedAt?: string;
	/** Direct-child subtask total — 0 for a leaf task (§9.3 rule: direct children only). */
	totalSubtasks: number;
	/** Direct children complete or skipped (same "done" rule as §9.1). */
	completedSubtasks: number;
}

export interface GoalDashboardModelOptions {
	commands?: GoalCommands;
	maxAutonomousRuns?: number;
	idleContinuationBackoff?: boolean;
	/** Report the runs line for a finite allowance (default on). */
	showAutonomousRuns?: boolean;
	focused: boolean;
	otherOpenGoals: number;
	ledgerEvents?: readonly GoalLedgerEvent[];
	activityLimit?: number;
	/** §9.5: omit task sections when tasks are disabled by settings. */
	tasksDisabled?: boolean;
}
