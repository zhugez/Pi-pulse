export type GateDecision = "proceed" | "revise" | "blocked";

export type ConsultationTrigger = "manual" | "executor-requested" | "turn-gate";

export type GateTrigger =
  "repeated-tool-call" | "completion-review" | "custom-rule";

export type AdvisorTrigger = ConsultationTrigger | GateTrigger;

export type ExecutionEffect = "continued" | "tool-blocked" | "session-blocked";

export interface AdvisorInvocationRecord {
  cost?: number;
  decision?: GateDecision;
  followUp?: boolean;
  executionEffect: ExecutionEffect;
  failure?: string;
  kind: "markdown" | "gate";
  model: string;
  trigger: AdvisorTrigger;
  usage?: unknown;
}
