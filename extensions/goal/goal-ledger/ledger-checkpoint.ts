import * as fs from "node:fs";
import * as path from "node:path";
import { buildLedgerIndex, type GoalLedgerIndex } from "../goal-ledger-index.ts";
import { nowIso } from "../goal-record.ts";
import { renameAtomicSync } from "../storage/atomic-rename.ts";
import { isValidLedgerEvent, parseLedgerLines, sanitizeEvent, type GoalLedgerEvent, type GoalLedgerReadResult } from "./ledger-events.ts";
import { applyLedgerEvents, freshAccumulator, type ReconstructAccumulator, type ReconstructedGoalState, type ReconstructedLedgerState } from "./ledger-reconstruct.ts";

// ---------------------------------------------------------------------------
// Ledger checkpoint (reliability campaign 2026-08-09)
//
// The zero-op cache bounds steady-state reads, but a fresh session still reads
// and parses the complete JSONL ledger. The checkpoint bounds the COLD path:
// it stores the reconstructed accumulator (state + focus bookkeeping), the
// per-goal recent-event tails, and the byte position of the ledger it covers.
// A cold read then costs 2 fs ops (checkpoint read + stat) when covered, or a
// bounded positioned tail read when the ledger grew. The JSONL ledger itself
// is untouched and remains authoritative: the checkpoint is a best-effort
// optimization — missing/corrupt/version-mismatched checkpoints fall back to
// the full parse, and any coveredBytes mismatch (external edits, truncation)
// falls back or replays the tail.
// ---------------------------------------------------------------------------

export const LEDGER_CHECKPOINT_FILE = ".goal-ledger-checkpoint.json";
export const LEDGER_CHECKPOINT_VERSION = 4;
const CHECKPOINT_RECENT_CAP = 12;

/** In-memory ledger checkpoint (maps in native form). */
export interface LedgerCheckpoint {
  version: typeof LEDGER_CHECKPOINT_VERSION;
  format: "goal-ledger-checkpoint";
  createdAt: string;
  /** Byte length of the ledger covered (compared against stat().size). */
  coveredBytes: number;
  /** Number of ledger events covered. */
  coveredEvents: number;
  /** Pre-finalize accumulator (focus bookkeeping kept for incremental tail apply). */
  acc: ReconstructAccumulator;
  /** Per-goal recent-event tails (capped), already sanitized. */
  recentEventsByGoal: Map<string, GoalLedgerEvent[]>;
  runtimeIndex: Map<string, GoalLedgerIndex>;
}

export interface LedgerStateReadResult {
  state: ReconstructedLedgerState;
  recentEventsByGoal: Map<string, GoalLedgerEvent[]>;
  malformed: number;
  coveredBytes: number;
  coveredEvents: number;
  source: "cache" | "checkpoint" | "tail" | "full";
}

export function goalIdOf(event: GoalLedgerEvent): string | null {
  return "goalId" in event ? event.goalId : null;
}

export function checkpointPathFor(filePath: string): string {
  return path.join(path.dirname(filePath), LEDGER_CHECKPOINT_FILE);
}

/** JSON-safe checkpoint shape (Maps serialized as arrays). */
function checkpointToJson(cp: LedgerCheckpoint): unknown {
  const goalStateToJson = (s: ReconstructedGoalState) => ({
    goalId: s.goalId,
    latestStatus: s.latestStatus,
    latestFocus: s.latestFocus,
    latestPauseReason: s.latestPauseReason,
    latestPauseSuggestedAction: s.latestPauseSuggestedAction,
    latestAuditorResult: s.latestAuditorResult,
    latestAuditId: s.latestAuditId,
    latestOracleResult: s.latestOracleResult,
    createdAt: s.createdAt,
    completedAt: s.completedAt,
    abortedAt: s.abortedAt,
    tweakedAt: s.tweakedAt,
    resumedAt: s.resumedAt,
  });
  const mapToJson = (m: Map<string, ReconstructedGoalState>) => Array.from(m.values()).map(goalStateToJson);
  return {
    version: cp.version,
    format: cp.format,
    createdAt: cp.createdAt,
    coveredBytes: cp.coveredBytes,
    coveredEvents: cp.coveredEvents,
    acc: {
      goals: mapToJson(cp.acc.goals),
      terminalGoals: mapToJson(cp.acc.terminalGoals),
      focusedGoalId: cp.acc.focusedGoalId,
      focusGeneration: cp.acc.focusGeneration,
      focusGenByGoal: Array.from(cp.acc.focusGenByGoal.entries()),
    },
    recentEventsByGoal: Array.from(cp.recentEventsByGoal.entries()),
    runtimeIndex: Array.from(cp.runtimeIndex, ([id, entry]) => [id, { ...entry, oracle: Array.from(entry.oracle) }]),
  };
}

function parseGoalState(value: unknown): ReconstructedGoalState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (typeof o.goalId !== "string") return null;
  const latestStatus = o.latestStatus;
  if (latestStatus !== "active" && latestStatus !== "paused" && latestStatus !== "complete" && latestStatus !== "aborted" && latestStatus !== "unknown") return null;
  const auditor = o.latestAuditorResult as Record<string, unknown> | undefined;
  if (auditor !== undefined) {
    if (auditor.verdict !== "approved" && auditor.verdict !== "disapproved" && auditor.verdict !== "error") return null;
    if (typeof auditor.report !== "string" || typeof auditor.at !== "string") return null;
  }
  const oracle = o.latestOracleResult as Record<string, unknown> | undefined;
  if (oracle !== undefined && (!oracle || typeof oracle.fingerprint !== "string" || typeof oracle.adviceId !== "string" || typeof oracle.summary !== "string" || typeof oracle.at !== "string"
   || !["actionable", "needs_human", "insufficient_context"].includes(oracle.disposition as string))) return null;
  return {
    goalId: o.goalId,
    latestStatus,
    latestFocus: o.latestFocus === true,
    latestAuditId: typeof o.latestAuditId === "string" ? o.latestAuditId : undefined,
    latestOracleResult: oracle as ReconstructedGoalState["latestOracleResult"],
    latestPauseReason: typeof o.latestPauseReason === "string" ? o.latestPauseReason : undefined,
    latestPauseSuggestedAction: typeof o.latestPauseSuggestedAction === "string" ? o.latestPauseSuggestedAction : undefined,
    latestAuditorResult: auditor
      ? { verdict: auditor.verdict as "approved" | "disapproved" | "error", report: auditor.report as string, at: auditor.at as string }
      : undefined,
    createdAt: typeof o.createdAt === "string" ? o.createdAt : undefined,
    completedAt: typeof o.completedAt === "string" ? o.completedAt : undefined,
    abortedAt: typeof o.abortedAt === "string" ? o.abortedAt : undefined,
    tweakedAt: typeof o.tweakedAt === "string" ? o.tweakedAt : undefined,
    resumedAt: typeof o.resumedAt === "string" ? o.resumedAt : undefined,
  };
}

/** Parse + validate a checkpoint file body; null on any mismatch (version/format/shape). */
export function checkpointFromJson(value: unknown): LedgerCheckpoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (o.version !== LEDGER_CHECKPOINT_VERSION) return null;
  if (o.format !== "goal-ledger-checkpoint") return null;
  if (typeof o.coveredBytes !== "number" || !Number.isSafeInteger(o.coveredBytes) || o.coveredBytes < 0) return null;
  if (typeof o.coveredEvents !== "number" || !Number.isSafeInteger(o.coveredEvents) || o.coveredEvents < 0) return null;
  const accRaw = o.acc as Record<string, unknown> | undefined;
  if (!accRaw || typeof accRaw.focusGeneration !== "number" || !Number.isSafeInteger(accRaw.focusGeneration) || !Array.isArray(accRaw.goals) || !Array.isArray(accRaw.terminalGoals) || !Array.isArray(accRaw.focusGenByGoal) || !Array.isArray(o.recentEventsByGoal)) return null;
  const goals = new Map<string, ReconstructedGoalState>();
  for (const raw of Array.isArray(accRaw.goals) ? accRaw.goals : []) {
    const s = parseGoalState(raw);
    if (!s) return null;
    goals.set(s.goalId, s);
  }
  const terminalGoals = new Map<string, ReconstructedGoalState>();
  for (const raw of Array.isArray(accRaw.terminalGoals) ? accRaw.terminalGoals : []) {
    const s = parseGoalState(raw);
    if (!s) return null;
    terminalGoals.set(s.goalId, s);
  }
  const focusGenByGoal = new Map<string, number>();
  for (const [gid, gen] of Array.isArray(accRaw.focusGenByGoal) ? accRaw.focusGenByGoal : []) {
    if (typeof gid === "string" && typeof gen === "number") focusGenByGoal.set(gid, gen);
  }
  const recentEventsByGoal = new Map<string, GoalLedgerEvent[]>();
  for (const [gid, evs] of Array.isArray(o.recentEventsByGoal) ? o.recentEventsByGoal : []) {
    if (typeof gid !== "string" || !Array.isArray(evs)) continue;
    const clean: GoalLedgerEvent[] = [];
    for (const ev of evs) {
      if (isValidLedgerEvent(ev)) clean.push(sanitizeEvent(ev));
    }
    if (clean.length > 0) recentEventsByGoal.set(gid, clean);
  }
  if (!Array.isArray(o.runtimeIndex)) return null;
  const runtimeIndex = new Map<string, GoalLedgerIndex>();
  for (const pair of o.runtimeIndex) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string") return null;
    const entry = pair[1];
    if (!entry || !Array.isArray(entry.recent) || !Array.isArray(entry.activity) || !Array.isArray(entry.oracle)) return null;
    if (entry.recent.length > 12 || entry.activity.length > 64) return null;
    if (entry.activity.length > 0 && !entry.lastActivityEvent) return null;
    if (![...entry.recent, ...entry.activity, ...[entry.audit, entry.auditStarted, entry.settledAudit, entry.completion, entry.lifecycle, entry.lastActivityEvent].filter(Boolean)].every(isValidLedgerEvent)) return null;
    if (!entry.oracle.every((p: unknown[]) => {
     if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "string" || !p[1] || typeof p[1] !== "object") return false;
     const state = p[1] as Record<string, unknown>;
     if (!Number.isSafeInteger(state.failedAttempts) || (state.failedAttempts as number) < 0 || typeof state.followupAttempted !== "boolean") return false;
     const result = state.result as Record<string, unknown> | undefined;
     if (result !== undefined && (!result || typeof result.adviceId !== "string" || typeof result.summary !== "string" || !["actionable", "needs_human", "insufficient_context"].includes(result.disposition as string))) return false;
     const failure = state.lastFailure as Record<string, unknown> | undefined;
     return failure === undefined || Boolean(failure && typeof failure.errorCode === "string" && typeof failure.message === "string");
    })) return null;
    runtimeIndex.set(pair[0], { ...entry, oracle: new Map(entry.oracle) });
  }
  return {
    runtimeIndex,
    version: LEDGER_CHECKPOINT_VERSION,
    format: "goal-ledger-checkpoint",
    createdAt: typeof o.createdAt === "string" ? o.createdAt : "",
    coveredBytes: o.coveredBytes,
    coveredEvents: o.coveredEvents,
    acc: {
      goals,
      terminalGoals,
      focusedGoalId: typeof accRaw.focusedGoalId === "string" ? accRaw.focusedGoalId : null,
      focusGeneration: accRaw.focusGeneration,
      focusGenByGoal,
    },
    recentEventsByGoal,
  };
}

/** Atomic checkpoint write: temp file + rename in the ledger directory. Best-effort. */
export function writeLedgerCheckpointAtomic(filePath: string, cp: LedgerCheckpoint): void {
  const tmp = `${checkpointPathFor(filePath)}.tmp-${process.pid}`;
  let written = false;
  try {
    const cpPath = checkpointPathFor(filePath);
    fs.writeFileSync(tmp, JSON.stringify(checkpointToJson(cp)), "utf8");
    written = true;
    renameAtomicSync(tmp, cpPath);
  } catch (err) {
    if (written) { try { fs.unlinkSync(tmp); } catch { /* best effort */ } }
    // The checkpoint is an optimization; a failed write only costs a full
    // parse on the next cold read.
    console.error("[goal-ledger] checkpoint write failed:", err);
  }
}

/** Append one event to a per-goal recent tail, keeping the newest cap entries. */
export function appendRecent(recent: Map<string, GoalLedgerEvent[]>, goalId: string, event: GoalLedgerEvent): void {
  const tail = recent.get(goalId) ?? [];
  tail.push(event);
  if (tail.length > CHECKPOINT_RECENT_CAP) tail.splice(0, tail.length - CHECKPOINT_RECENT_CAP);
  recent.set(goalId, tail);
}

/** Build a checkpoint from full events (used to bootstrap / refresh). */
export function buildCheckpointFromEvents(events: GoalLedgerEvent[], coveredBytes: number): LedgerCheckpoint {
  const runtimeIndex = buildLedgerIndex(events);
  return {
    version: LEDGER_CHECKPOINT_VERSION,
    format: "goal-ledger-checkpoint",
    createdAt: nowIso(),
    coveredBytes,
    coveredEvents: events.length,
    acc: applyLedgerEvents(freshAccumulator(), events),
    recentEventsByGoal: new Map(Array.from(runtimeIndex, ([id, entry]) => [id, [...entry.recent]])),
    runtimeIndex,
  };
}

/** Positioned read of the ledger bytes past `offset`, parsed as JSONL. */
export function readLedgerTailFrom(filePath: string, offset: number): GoalLedgerReadResult {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.max(0, size - offset);
      const buf = Buffer.alloc(len);
      if (len > 0) fs.readSync(fd, buf, 0, len, offset);
      return parseLedgerLines(buf.toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { events: [], malformed: 0 };
  }
}
