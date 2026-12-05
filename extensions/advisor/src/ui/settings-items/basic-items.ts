import type { SettingItem } from "@earendil-works/pi-tui";
import { DEFAULT_SCOUT_TIMEOUT_MS } from "../../config/types.ts";
import {
  numericValues,
  settingValue,
  TOGGLE_VALUES,
} from "../settings-formatting.ts";
import type { AdvisorSettings } from "../types.ts";

export const toggle = (
  id: string,
  label: string,
  description: string,
  value: boolean | undefined,
  defaultValue: boolean
): SettingItem => ({
  currentValue: settingValue(value, defaultValue),
  description,
  id,
  label,
  values: TOGGLE_VALUES,
});

export const scoutTimeoutItem = (settings: AdvisorSettings): SettingItem => {
  const timeoutMs = settings.scoutTimeoutMs ?? DEFAULT_SCOUT_TIMEOUT_MS;

  return {
    currentValue: String(timeoutMs),
    description:
      "Maximum time for Scout's response stream; model and auth resolution happen before this timeout starts.",
    id: "scoutTimeoutMs",
    label: "Scout timeout ms",
    values: numericValues(
      timeoutMs,
      [5000, 10_000, 15_000, 30_000, 45_000, 60_000, 90_000, 120_000]
    ),
  };
};
