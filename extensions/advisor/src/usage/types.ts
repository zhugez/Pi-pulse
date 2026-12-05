export interface AdvisorUsageSnapshot {
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number;
  input?: number;
  output?: number;
  totalTokens?: number;
}

export interface AdvisorUsageTotals {
  cacheRead?: number;
  cacheWrite?: number;
  calls: number;
  cost?: number;
  costCalls: number;
  input?: number;
  knownCalls: number;
  output?: number;
  totalTokens?: number;
}
