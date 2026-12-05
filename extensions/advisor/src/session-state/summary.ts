import { formatAdvisorUsageTotals } from "../usage.ts";
import type { AdvisorUsageTotals } from "../usage.ts";
import type {
  AdvisorInvocationRecord,
  AdvisorTrigger,
  ExecutionEffect,
} from "./types.ts";

const decisionsLine = (invocations: AdvisorInvocationRecord[]) => {
  const gates = invocations.filter((item) => item.kind === "gate");

  const parts: string[] = [];

  for (const decision of ["proceed", "revise", "blocked"] as const) {
    const count = gates.filter((item) => item.decision === decision).length;

    if (count > 0) {
      parts.push(`${count} ${decision}`);
    }
  }

  return parts.join(", ") || "none";
};

const countTrigger = (
  invocations: AdvisorInvocationRecord[],
  trigger: AdvisorTrigger
) => invocations.filter((item) => item.trigger === trigger).length;

const triggersLine = (invocations: AdvisorInvocationRecord[]) =>
  (
    (
      [
        "manual",
        "executor-requested",
        "turn-gate",
        "repeated-tool-call",
        "completion-review",
        "custom-rule",
      ] as const
    )
      .filter((trigger) => countTrigger(invocations, trigger) > 0)
      .join(", ") || "none"
  );

export interface SessionSummaryInput {
  consumedCalls: number;
  draftConsultations: number;
  interventions: number;
  invocations: AdvisorInvocationRecord[];
  jevLines: string[];
  limit: number | undefined;
  outcomes: number;
  totals: AdvisorUsageTotals;
}

/** Renders the non-empty Session Advisor Summary block. */
export const formatSessionSummary = ({
  consumedCalls,
  draftConsultations,
  interventions,
  invocations,
  jevLines,
  limit,
  outcomes,
  totals,
}: SessionSummaryInput) => {
  const markdown = invocations.filter((item) => item.kind === "markdown");
  const gates = invocations.filter((item) => item.kind === "gate");

  const effects = (effect: ExecutionEffect) =>
    invocations.filter((item) => item.executionEffect === effect).length;

  const failures = invocations
    .filter((item) => item.failure)
    .map((item) => item.failure);

  const models =
    [...new Set(invocations.map((item) => item.model).filter(Boolean))].join(
      ", "
    ) || "unknown";

  const budget =
    limit === undefined
      ? `${consumedCalls} used; unlimited remaining`
      : `${consumedCalls} / ${limit} used; ${Math.max(0, limit - consumedCalls)} remaining`;

  return [
    "[Session Advisor Summary]",
    `Consultations: ${markdown.length} Markdown (${countTrigger(invocations, "manual")} manual, ${countTrigger(invocations, "executor-requested")} executor-requested), automatic gates: ${gates.length}`,
    `Triggers: ${triggersLine(invocations)}`,
    `Models: ${models}`,
    `Budget: ${budget}`,
    `Usage: ${formatAdvisorUsageTotals(totals)}`,
    `Markdown advice: ${markdown.length} responses (${draftConsultations} with drafts)`,
    `Follow-ups: ${markdown.filter((item) => item.followUp).length}`,
    `Outcome reports: ${outcomes}`,
    `Gate decisions: ${decisionsLine(invocations)}`,
    `Loop matching: normalized tool signatures; ${interventions} gate intervention${interventions === 1 ? "" : "s"}`,
    `Execution effects: ${effects("tool-blocked")} tool blocked, ${effects("session-blocked")} sessions blocked, ${effects("continued")} continued`,
    `Failures: ${failures.length ? failures.join(", ") : "none"}`,
    ...jevLines,
  ].join("\n");
};
