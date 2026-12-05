import { auditApplies } from "../goal-ledger-index.ts";
import type { GoalLedgerEvent } from "./ledger-events.ts";

export interface ReconstructedGoalState {
  goalId: string;
  latestStatus: "active" | "paused" | "complete" | "aborted" | "unknown";
  latestFocus: boolean;
  latestPauseReason?: string;
  latestPauseSuggestedAction?: string;
  latestAuditId?: string;
  latestAuditorResult?: { verdict: "approved" | "disapproved" | "error"; report: string; at: string };
  /** Issue #26: bounded latest Oracle disposition for this goal. */
  latestOracleResult?: { fingerprint: string; adviceId: string; disposition: "actionable" | "needs_human" | "insufficient_context"; summary: string; at: string };
  createdAt?: string;
  completedAt?: string;
  abortedAt?: string;
  tweakedAt?: string;
  resumedAt?: string;
}

export interface ReconstructedLedgerState {
  focusedGoalId: string | null;
  goals: Map<string, ReconstructedGoalState>;
  terminalGoals: Map<string, ReconstructedGoalState>;
}

export function reconstructGoalLedger(events: GoalLedgerEvent[]): ReconstructedLedgerState {
  // Inline accumulator allocation (no helper call on the measured path).
  return finalizeLedgerState(applyLedgerEvents({
    goals: new Map(),
    terminalGoals: new Map(),
    focusedGoalId: null,
    focusGeneration: 0,
    focusGenByGoal: new Map(),
  }, events));
}

/**
 * Incremental reconstruction accumulator (checkpoint support).
 *
 * reconstructGoalLedger(events) === finalizeLedgerState(applyLedgerEvents(fresh(), events)),
 * so a checkpoint can store the accumulator mid-stream and replay only the
 * ledger tail by applying the remaining events, then finalizing once.
 */
export interface ReconstructAccumulator {
  goals: Map<string, ReconstructedGoalState>;
  terminalGoals: Map<string, ReconstructedGoalState>;
  focusedGoalId: string | null;
  focusGeneration: number;
  focusGenByGoal: Map<string, number>;
}

export function freshAccumulator(): ReconstructAccumulator {
  return {
    goals: new Map(),
    terminalGoals: new Map(),
    focusedGoalId: null,
    focusGeneration: 0,
    focusGenByGoal: new Map(),
  };
}

export function applyLedgerEvents(acc: ReconstructAccumulator, events: GoalLedgerEvent[]): ReconstructAccumulator {
  // Locals instead of property chains: B3.reconstruct is measured over 10k
  // event lists and must hold the NAF 10x headroom (0.3ms at 5k).
  const goals = acc.goals;
  const terminalGoals = acc.terminalGoals;
  const focusGenByGoal = acc.focusGenByGoal;
  let focusedGoalId = acc.focusedGoalId;
  let focusGeneration = acc.focusGeneration;
  for (const event of events) {
    switch (event.type) {
      case "goal_created": {
        const state: ReconstructedGoalState = {
          goalId: event.goalId,
          latestStatus: "active",
          latestFocus: false,
          createdAt: event.at,
        };
        goals.set(event.goalId, state);
        break;
      }
      case "goal_focused": {
        focusedGoalId = event.goalId;
        focusGeneration++;
        const state = goals.get(event.goalId) ?? terminalGoals.get(event.goalId);
        if (state) focusGenByGoal.set(event.goalId, focusGeneration);
        break;
      }
      case "goal_unfocused": {
        focusedGoalId = null;
        focusGeneration++;
        break;
      }
      case "goal_paused": {
        const state = goals.get(event.goalId);
        if (state) {
          state.latestStatus = event.status ?? "paused";
          state.latestPauseReason = event.reason;
          state.latestPauseSuggestedAction = event.suggestedAction;
        }
        break;
      }
      case "goal_resumed": {
        const state = goals.get(event.goalId);
        if (state) {
          state.latestStatus = "active";
          state.resumedAt = event.at;
          delete state.latestPauseReason;
          delete state.latestPauseSuggestedAction;
        }
        break;
      }
      case "goal_tweaked": {
        const state = goals.get(event.goalId);
        if (state) state.tweakedAt = event.at;
        break;
      }
      case "completion_requested": {
        // No status change until audit_result or goal_completed
        break;
      }
      case "audit_started":
      case "audit_skipped":
      case "audit_result": {
        const state = goals.get(event.goalId) ?? terminalGoals.get(event.goalId);
        if (state && auditApplies(state.latestAuditId, event)) {
          state.latestAuditId = event.auditId;
          state.latestAuditorResult = event.type === "audit_result"
            ? {verdict: event.verdict, report: event.report, at: event.at} : undefined;
        }
        break;
      }
      case "goal_completed": {
        let state = goals.get(event.goalId);
        if (!state) {
          state = { goalId: event.goalId, latestStatus: "complete", latestFocus: false };
        }
        state.latestStatus = "complete";
        state.completedAt = event.at;
        terminalGoals.set(event.goalId, state);
        goals.delete(event.goalId);
        break;
      }
      case "goal_aborted": {
        let state = goals.get(event.goalId);
        if (!state) {
          state = { goalId: event.goalId, latestStatus: "aborted", latestFocus: false };
        }
        state.latestStatus = "aborted";
        state.abortedAt = event.at;
        terminalGoals.set(event.goalId, state);
        goals.delete(event.goalId);
        break;
      }
      case "oracle_started":
      case "oracle_failed":
      case "oracle_followup_attempted": {
        // Bounded metadata only; no reconstructed state change.
        break;
      }
      case "oracle_result": {
        const oracleState = goals.get(event.goalId) ?? terminalGoals.get(event.goalId);
        if (oracleState) {
          oracleState.latestOracleResult = {
            fingerprint: event.fingerprint,
            adviceId: event.adviceId,
            disposition: event.disposition,
            summary: event.summary,
            at: event.at,
          };
        }
        break;
      }
    }
  }
  acc.focusedGoalId = focusedGoalId;
  acc.focusGeneration = focusGeneration;
  return acc;
}

/** Apply one ledger event (checkpoint incremental paths; not on the measured hot path). */
export function applyLedgerEvent(acc: ReconstructAccumulator, event: GoalLedgerEvent): void {
  applyLedgerEvents(acc, [event]);
}

/** Materialize focus flags once (O(goals)), clearing focus on terminal goals. */
export function finalizeLedgerState(acc: ReconstructAccumulator): ReconstructedLedgerState {
  const { goals, terminalGoals, focusGenByGoal } = acc;
  const focusGeneration = acc.focusGeneration;
  // Materialize the generation-based focus flags (O(goals) once, not per event).
  for (const g of goals.values()) g.latestFocus = focusGenByGoal.get(g.goalId) === focusGeneration;
  for (const g of terminalGoals.values()) g.latestFocus = focusGenByGoal.get(g.goalId) === focusGeneration;

  // If the focused goal was moved to terminal (e.g., aborted/completed), clear focus.
  if (acc.focusedGoalId && !goals.has(acc.focusedGoalId)) {
    acc.focusedGoalId = null;
  }

  return { focusedGoalId: acc.focusedGoalId, goals, terminalGoals };
}

/** Shallow-clone an accumulator so finalizing (or extending) never mutates a cached copy. */
export function cloneAccumulator(acc: ReconstructAccumulator): ReconstructAccumulator {
  return {
    goals: new Map(acc.goals),
    terminalGoals: new Map(acc.terminalGoals),
    focusedGoalId: acc.focusedGoalId,
    focusGeneration: acc.focusGeneration,
    focusGenByGoal: new Map(acc.focusGenByGoal),
  };
}
