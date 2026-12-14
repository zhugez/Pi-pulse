import { asRecord, normalizePositiveSafeInteger, safeIdPart } from "../goal-record.ts";

export type GoalLedgerEvent =
  | { type: "goal_created"; goalId: string; objective: string; sisyphus: boolean; autoContinue: boolean; at: string }
  | { type: "goal_focused"; goalId: string; reason: string; at: string }
  | { type: "goal_unfocused"; reason: string; at: string }
  | { type: "goal_paused"; goalId: string; reason: string; suggestedAction?: string; status?: "paused"; source?: "user" | "agent"; at: string }
  | { type: "goal_resumed"; goalId: string; reason: string; at: string }
  | { type: "goal_tweaked"; goalId: string; changeSummary: string; at: string }
  | { type: "auditor_toggled"; goalId: string; enabled: boolean; at: string }
  | { type: "completion_requested"; goalId: string; summary?: string; at: string }
  | { type: "audit_started"; goalId: string; auditId?: string; provider?: string; model?: string; thinkingLevel?: string; at: string }
  | { type: "audit_result"; goalId: string; auditId?: string; verdict: "approved" | "disapproved" | "error"; report: string; at: string }
  | { type: "audit_skipped"; goalId: string; auditId?: string; reason: "disabled" | "user_aborted"; provider?: string; model?: string; thinkingLevel?: string; at: string }
  | { type: "goal_completed"; goalId: string; archivePath?: string; at: string }
  | { type: "goal_archived"; goalId: string; archivePath: string; at: string }
  | { type: "goal_archive_failed"; goalId: string; message: string; at: string }
  | { type: "goal_aborted"; goalId: string; reason: string; archivePath?: string; at: string }
  | { type: "task_list_set"; goalId: string; taskCount: number; blockCompletion: boolean; at: string }
  | { type: "task_complete"; goalId: string; taskId: string; evidence?: string; at: string }
  | { type: "task_skipped"; goalId: string; taskId: string; reason: string; at: string }
  | { type: "task_reopened"; goalId: string; taskId: string; at: string }
  | { type: "task_started"; goalId: string; taskId: string; at: string }
  | { type: "goal_budget_changed"; goalId: string; oldBudget: number | null; newBudget: number | null; tokensUsed: number; at: string }
  | { type: "goal_budget_limited"; goalId: string; budget: number; tokensUsed: number; at: string }
  | { type: "goal_budget_warning"; goalId: string; budget: number; tokensUsed: number; pct: number; at: string }
  | { type: "goal_stalled"; goalId: string; reason: string; at: string }
  | { type: "goal_blocked"; goalId: string; reason: string; source: "agent" | "system"; at: string }
  | { type: "oracle_started"; goalId: string; fingerprint: string; provider: string; model: string; thinkingLevel?: string; reason: string; at: string }
  | { type: "oracle_result"; goalId: string; fingerprint: string; adviceId: string; disposition: "actionable" | "needs_human" | "insufficient_context"; summary: string; recommendedTitle?: string; at: string }
  | { type: "oracle_failed"; goalId: string; fingerprint: string; attempt: number; errorCode: "config" | "provider" | "aborted" | "invalid_output"; message: string; at: string }
  | { type: "oracle_followup_attempted"; goalId: string; fingerprint: string; adviceId: string; firstToolName: string; at: string };

export interface GoalLedgerReadResult {
  events: GoalLedgerEvent[];
  malformed: number;
  /** Opaque generation for borrowed, read-only history views; replaced on append/refresh. */
  revision?: object;
}

/** Parse a JSONL ledger body into sanitized events + a malformed-line count. */
export function parseLedgerLines(content: string): GoalLedgerReadResult {
  const events: GoalLedgerEvent[] = [];
  // Goal IDs repeat across most rows. A bounded per-read map avoids repeated sanitation.
  const goalIds = new Map<string, string>();
  let malformed = 0;
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isValidLedgerEvent(parsed)) {
        if ("goalId" in parsed) {
          let id = goalIds.get(parsed.goalId);
          if (id === undefined) { id = safeIdPart(parsed.goalId); if (goalIds.size < 1024) goalIds.set(parsed.goalId, id); }
          parsed.goalId = id;
        }
        events.push(parsed);
      } else {
        malformed++;
      }
    } catch {
      malformed++;
    }
  }
  return { events, malformed };
}

const optionalString = (value: unknown) => value === undefined || typeof value === "string";
const validBudget = (value: unknown) => value === null || normalizePositiveSafeInteger(value) !== undefined;
const validAuditModel = (obj: Record<string, unknown>) =>
  optionalString(obj.provider) && optionalString(obj.model) && optionalString(obj.thinkingLevel);

export function isValidLedgerEvent(value: unknown): value is GoalLedgerEvent {
  const obj = asRecord(value);
  if (!obj || typeof obj.at !== "string" || typeof obj.type !== "string") return false;
  const { type } = obj;
  if (type === "goal_unfocused") return typeof obj.reason === "string";
  if (typeof obj.goalId !== "string") return false;
  if ((type === "audit_started" || type === "audit_result" || type === "audit_skipped") &&
      obj.auditId !== undefined && (typeof obj.auditId !== "string" || !obj.auditId)) return false;
  switch (type) {
    case "goal_created":
      return typeof obj.objective === "string" && typeof obj.sisyphus === "boolean" && typeof obj.autoContinue === "boolean";
    case "goal_focused":
    case "goal_resumed":
    case "goal_stalled":
      return typeof obj.reason === "string";
    case "goal_paused":
      return typeof obj.reason === "string" && optionalString(obj.suggestedAction) && (obj.status === undefined || obj.status === "paused") && (obj.source === undefined || obj.source === "user" || obj.source === "agent");
    case "goal_tweaked":
      return typeof obj.changeSummary === "string";
    case "auditor_toggled":
      return typeof obj.enabled === "boolean";
    case "completion_requested":
      return optionalString(obj.summary);
    case "audit_started":
      return validAuditModel(obj);
    case "audit_result":
      return (obj.verdict === "approved" || obj.verdict === "disapproved" || obj.verdict === "error") && typeof obj.report === "string";
    case "audit_skipped":
      return (obj.reason === "disabled" || obj.reason === "user_aborted") && validAuditModel(obj);
    case "goal_completed":
      return optionalString(obj.archivePath);
    case "goal_archived":
      return typeof obj.archivePath === "string";
    case "goal_archive_failed":
      return typeof obj.message === "string";
    case "goal_aborted":
      return typeof obj.reason === "string" && optionalString(obj.archivePath);
    case "task_list_set":
      return typeof obj.taskCount === "number" && typeof obj.blockCompletion === "boolean";
    case "task_complete":
      return typeof obj.taskId === "string" && optionalString(obj.evidence);
    case "task_skipped":
      return typeof obj.taskId === "string" && typeof obj.reason === "string";
    case "task_reopened":
    case "task_started":
      return typeof obj.taskId === "string";
    case "goal_budget_changed":
      return validBudget(obj.oldBudget) && validBudget(obj.newBudget) && typeof obj.tokensUsed === "number";
    case "goal_budget_limited":
      return typeof obj.budget === "number" && typeof obj.tokensUsed === "number";
    case "goal_budget_warning":
      return typeof obj.budget === "number" && typeof obj.tokensUsed === "number" && typeof obj.pct === "number";
    case "goal_blocked":
      return typeof obj.reason === "string" && (obj.source === "agent" || obj.source === "system");
    case "oracle_started":
      return typeof obj.fingerprint === "string" && typeof obj.provider === "string" && typeof obj.model === "string" && typeof obj.reason === "string" && optionalString(obj.thinkingLevel);
    case "oracle_result":
      return typeof obj.fingerprint === "string" && typeof obj.adviceId === "string" && (obj.disposition === "actionable" || obj.disposition === "needs_human" || obj.disposition === "insufficient_context") && typeof obj.summary === "string";
    case "oracle_failed":
      return typeof obj.fingerprint === "string" && typeof obj.attempt === "number" && (obj.errorCode === "config" || obj.errorCode === "provider" || obj.errorCode === "aborted" || obj.errorCode === "invalid_output") && typeof obj.message === "string";
    case "oracle_followup_attempted":
      return typeof obj.fingerprint === "string" && typeof obj.adviceId === "string" && typeof obj.firstToolName === "string";
    default:
      return false;
  }
}

export function sanitizeEvent(event: GoalLedgerEvent, owned = false): GoalLedgerEvent {
  if (!("goalId" in event)) return event;
  const goalId = safeIdPart(event.goalId);
  // Parsed JSON is privately owned; avoid allocating a second object per line.
  // Caller-supplied append events still get a defensive copy.
  if (owned) { event.goalId = goalId; return event; }
  return { ...event, goalId };
}
