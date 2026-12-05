import { emptyAdvisorUsageTotals } from "../usage.ts";
import type { AdvisorUsageTotals } from "../usage.ts";
import type { AdvisorInvocationRecord } from "./types.ts";

export interface RepetitionState {
  count: number;
  interventions: number;
  previousSignature?: string;
}

export interface UsageState {
  invocations: AdvisorInvocationRecord[];
  totals: AdvisorUsageTotals;
}

export const freshRepetition = (): RepetitionState => ({
  count: 0,
  interventions: 0,
});

export const freshUsage = (): UsageState => ({
  invocations: [],
  totals: emptyAdvisorUsageTotals(),
});
