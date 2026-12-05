import { AdvisorFollowUpCache } from "./follow-up.ts";
import type {
  AdvisorFollowUpLookup,
  AdvisorFollowUpPayload,
} from "./follow-up.ts";
import { AdvisorJevLedgerState } from "./jev/ledger.ts";
import type { AdvisorJevUsage } from "./jev/ledger.ts";
import { addAdvisorUsage, formatAdvisorUsageStatus } from "./usage.ts";
import type { AdvisorUsageTotals } from "./usage.ts";
import { normalizeToolInput, normalizedToolSignature } from "./session-state/tool-signature.ts";
import type { NormalizedToolInput } from "./session-state/tool-signature.ts";
import type { GateDecision, ConsultationTrigger, GateTrigger, AdvisorInvocationRecord } from "./session-state/types.ts";
import {
  claimTrackedFiles,
  commitAdvice,
  freshAdviceLedger,
  issueAdvice,
  reattachedAdviceFor,
  reserveAdvice,
} from "./session-state/advice-ledger.ts";
import { freshRepetition, freshUsage } from "./session-state/initial-state.ts";
import { formatSessionSummary } from "./session-state/summary.ts";
export type { GateDecision, ConsultationTrigger, GateTrigger, AdvisorInvocationRecord };
export { normalizeToolInput, normalizedToolSignature };
export type { NormalizedToolInput };

export class AdvisorSessionState {
  #repetition = freshRepetition();
  #blockedReason?: string;
  #ledger = freshAdviceLedger();
  #usage = freshUsage();
  #consumedCalls = 0;
  #callReservations = new Set<string>();
  readonly #jev = new AdvisorJevLedgerState();
  readonly #followUps: AdvisorFollowUpCache;
  #sessionTurnOrdinal = 0;
  #turnsSinceConsultation = 0;

  constructor(now?: () => number) {
    this.#followUps = new AdvisorFollowUpCache(now);
  }

  resetTask() {
    this.#repetition = freshRepetition();
    this.#blockedReason = undefined;
    this.#ledger = freshAdviceLedger();
    this.#usage = freshUsage();
    this.#consumedCalls = 0;
    this.#callReservations.clear();
    this.#jev.reset();
    this.#followUps.clear();
    this.#sessionTurnOrdinal = 0;
    this.#turnsSinceConsultation = 0;
  }

  clearBlocked() {
    this.#blockedReason = undefined;
  }
  resetRepetition() {
    // Cumulative interventions feed the session summary and must survive this reset.
    this.#repetition.count = 0;
    this.#repetition.previousSignature = undefined;
  }
  get blocked() {
    return this.#blockedReason !== undefined;
  }
  get blockedReason() {
    return this.#blockedReason;
  }
  block(reason: string) {
    this.#blockedReason ??= reason;
  }

  recordToolCall<Input>(toolName: string, input: Input, threshold: number) {
    if (toolName === "ask_advisor") {
      return false;
    }

    const signature = normalizedToolSignature(toolName, input);
    this.#repetition.count =
      signature === this.#repetition.previousSignature
        ? this.#repetition.count + 1
        : 1;
    this.#repetition.previousSignature = signature;

    if (this.#repetition.count < threshold) {
      return false;
    }

    this.#repetition.interventions += 1;

    return true;
  }

  canConsult(limit: number | undefined, reservationId?: string) {
    const reservations =
      this.#callReservations.size -
      Number(
        reservationId !== undefined && this.#callReservations.has(reservationId)
      );

    return limit === undefined || this.#consumedCalls + reservations < limit;
  }
  reserveCall(id: string, limit: number | undefined) {
    if (this.#callReservations.has(id)) {
      return true;
    }

    if (!this.canConsult(limit)) {
      return false;
    }

    this.#callReservations.add(id);

    return true;
  }
  releaseCall(id: string) {
    this.#callReservations.delete(id);
  }
  clearCallReservations() {
    this.#callReservations.clear();
  }
  consumeCall(reservationId?: string) {
    if (reservationId !== undefined) {
      this.#callReservations.delete(reservationId);
    }

    this.#consumedCalls += 1;
  }
  remainingCalls(limit: number | undefined) {
    return limit === undefined
      ? undefined
      : Math.max(0, limit - this.#consumedCalls - this.#callReservations.size);
  }
  get consumedCalls() {
    return this.#consumedCalls;
  }

  advanceFollowUpToolCall() {
    this.#followUps.advanceToolCall();
  }

  clearFollowUps() {
    this.#followUps.clear();
  }

  followUpFor(adviceId: string): AdvisorFollowUpLookup {
    return this.#followUps.get(adviceId);
  }

  captureFollowUp(
    adviceId: string,
    payload: AdvisorFollowUpPayload,
    replacesAdviceId?: string
  ) {
    this.#followUps.capture(adviceId, payload, replacesAdviceId);
  }

  /** Counts one completed executor turn on both turn counters. The ordinal
   * feeds the filter override window and summary positions and is never reset
   * by anything; turnsSinceConsultation resets on every consultation. */
  recordCompletedTurn() {
    this.#sessionTurnOrdinal += 1;
    this.#turnsSinceConsultation += 1;
  }

  resetTurnsSinceConsultation() {
    this.#turnsSinceConsultation = 0;
  }

  get sessionTurnOrdinal() {
    return this.#sessionTurnOrdinal;
  }

  get turnsSinceConsultation() {
    return this.#turnsSinceConsultation;
  }

  /** Returns a copy of cumulative direct Advisor usage for this session. */
  get usageTotals(): AdvisorUsageTotals {
    return { ...this.#usage.totals };
  }

  /** Returns the footer-ready direct Advisor usage status for this session. */
  usageStatus() {
    return formatAdvisorUsageStatus(this.#usage.totals);
  }

  recordInvocation(record: AdvisorInvocationRecord) {
    this.#usage.invocations.push(record);
    addAdvisorUsage(this.#usage.totals, record.usage);
  }
  issueAdvice(
    id: string,
    advice: string,
    trigger: ConsultationTrigger,
    draft = false,
    normalizedQuestion?: string
  ) {
    issueAdvice(this.#ledger, id, advice, trigger, draft, normalizedQuestion);
  }

  /** Returns earlier advice for an exactly-matching normalized question. */
  reattachedAdviceFor(
    normalizedQuestion: string | undefined
  ): string | undefined {
    return reattachedAdviceFor(this.#ledger, normalizedQuestion);
  }
  claimTrackedFiles(paths: string[]) {
    return claimTrackedFiles(this.#ledger, paths);
  }

  reserveAdvice(id: string) {
    return reserveAdvice(this.#ledger, id);
  }

  commitAdvice(id: string) {
    return commitAdvice(this.#ledger, id);
  }

  releaseAdvice(id: string) {
    this.#ledger.pending.delete(id);
  }

  /** Compatibility helper for synchronous callers that can commit immediately. */
  claimAdvice(id: string) {
    const advice = this.reserveAdvice(id);

    if (!advice) {
      return;
    }

    this.commitAdvice(id);

    return advice;
  }

  recordJevFilterAllowed() {
    this.#jev.recordFilterAllowed();
  }
  recordJevFilterSkipped(repeat: boolean, normalizedQuestion?: string) {
    this.#jev.recordFilterSkipped(
      repeat,
      normalizedQuestion,
      this.#sessionTurnOrdinal
    );
  }
  get lastJevSkip() {
    return this.#jev.lastSkip;
  }
  recordJevFilterOverride() {
    this.#jev.recordFilterOverride();
  }
  recordJevFilterFailure() {
    this.#jev.recordFilterFailure();
  }
  recordJevFilterUsage(usage: AdvisorJevUsage) {
    this.#jev.recordFilterUsage(usage);
  }

  recordJevGateCheck(usage?: AdvisorJevUsage) {
    this.#jev.recordGateCheck(usage);
  }
  recordJevGateConsultation() {
    this.#jev.recordGateConsultation();
  }
  recordJevGateFailure() {
    this.#jev.recordGateFailure();
  }

  summary(limit: number | undefined) {
    const { invocations, totals } = this.#usage;
    const jevLines = this.#jev.summaryLines(invocations);

    if (
      invocations.length === 0 &&
      this.#repetition.interventions === 0 &&
      jevLines.length === 0
    ) {
      return;
    }

    return formatSessionSummary({
      consumedCalls: this.#consumedCalls,
      draftConsultations: this.#ledger.draftConsultations,
      interventions: this.#repetition.interventions,
      invocations,
      jevLines,
      limit,
      outcomes: this.#ledger.outcomes,
      totals,
    });
  }
}
