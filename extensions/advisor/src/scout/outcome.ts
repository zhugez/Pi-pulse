import type { AdvisorUsageSnapshot } from "../usage.ts";

export type ScoutFallbackCategory =
  | "required-group-overflow"
  | "invalid-protocol"
  | "missing-model"
  | "auth-error"
  | "provider-error"
  | "empty-response"
  | "malformed-response"
  | "invalid-selection"
  | "timeout";

export interface ScoutMetrics {
  availableCount: number;
  inputBytes: number;
  latencyMs: number;
  omittedBeforeScout: number;
  selectedCount: number;
  usage?: AdvisorUsageSnapshot;
}

export interface ScoutSelection {
  selectedIds: string[];
  synthesis: string;
}

export type ScoutOutcome =
  | {
      conversation: string;
      metrics: ScoutMetrics;
      model: string;
      ok: true;
      selectedLabels: string[];
      selection: ScoutSelection;
    }
  | {
      cancelled: true;
      ok: false;
    }
  | {
      cancelled?: false;
      category: ScoutFallbackCategory;
      message: string;
      metrics: ScoutMetrics;
      model: string;
      ok: false;
    };

export type ScoutLifecycleEvent =
  | { model: string; type: "call" }
  | { model: string; text: string; thinking: string; type: "chunk" }
  | { outcome: Extract<ScoutOutcome, { ok: true }>; type: "success" }
  | {
      outcome: Extract<
        ScoutOutcome,
        { ok: false; category: ScoutFallbackCategory }
      >;
      type: "fallback";
    }
  | { type: "cancelled" };
