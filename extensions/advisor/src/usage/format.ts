import type { AdvisorUsageSnapshot, AdvisorUsageTotals } from "./types.ts";

export const formatTokenCount = (value: number) => {
  if (value < 1000) {
    return String(value);
  }

  if (value < 10_000) {
    return `${(value / 1000).toFixed(1)}k`;
  }

  if (value < 1_000_000) {
    return `${Math.round(value / 1000)}k`;
  }

  if (value < 10_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }

  return `${Math.round(value / 1_000_000)}M`;
};

const formatCost = (value: number) => `$${value.toFixed(4)}`;

export const formatUsageFields = (usage: AdvisorUsageSnapshot): string | undefined => {
  const tokens = [
    usage.input === undefined ? undefined : `↑${formatTokenCount(usage.input)}`,
    usage.output === undefined
      ? undefined
      : `↓${formatTokenCount(usage.output)}`,
    usage.cacheRead === undefined
      ? undefined
      : `cr:${formatTokenCount(usage.cacheRead)}`,
    usage.cacheWrite === undefined
      ? undefined
      : `cw:${formatTokenCount(usage.cacheWrite)}`,
  ].filter((value): value is string => value !== undefined);

  if (tokens.length === 0 && usage.totalTokens !== undefined) {
    tokens.push(`tokens:${formatTokenCount(usage.totalTokens)}`);
  }

  if (usage.cost !== undefined) {
    tokens.push(formatCost(usage.cost));
  }

  return tokens.join(" · ") || undefined;
};

export const formatAdvisorUsageTotals = (totals: AdvisorUsageTotals) => {
  const usage = formatUsageFields(totals);
  const missing = totals.calls - totals.knownCalls;

  return (
    [usage, missing > 0 ? `${missing} without usage data` : undefined]
      .filter((value): value is string => value !== undefined)
      .join(" · ") || "unavailable"
  );
};

export const formatAdvisorUsageStatus = (totals: AdvisorUsageTotals) => {
  if (totals.calls === 0) {
    return undefined;
  }

  return `${totals.calls} call${totals.calls === 1 ? "" : "s"} · ${formatAdvisorUsageTotals(totals)}`;
};
