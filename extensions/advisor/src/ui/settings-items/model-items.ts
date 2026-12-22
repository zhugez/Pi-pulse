import type { Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import type { KeybindingsManager, SettingItem } from "@earendil-works/pi-tui";
import { modelRefs as configuredModels } from "../../config/state.ts";
import { SearchableModelMultiSelector } from "../model-multi-selector.ts";
import { SearchableModelSelector } from "../model-selector.ts";
import { FALLBACK_ADVISOR_MODEL_DISABLED } from "../types.ts";
import type { AdvisorSettings, RenderRequester } from "../types.ts";

export const advisorFallbackModelItem = (
  settings: AdvisorSettings,
  modelRefs: string[] | undefined,
  keybindings: KeybindingsManager | undefined,
  theme: Theme,
  tui: RenderRequester
): SettingItem => ({
  currentValue: settings.fallbackModel ?? FALLBACK_ADVISOR_MODEL_DISABLED,
  description:
    "Retry a failed Advisor request once with this optional model; the primary model remains unchanged.",
  id: "fallbackModel",
  label: "Fallback Advisor model",
  submenu: (_currentValue, done) =>
    new SearchableModelSelector({
      allOptions: [
        FALLBACK_ADVISOR_MODEL_DISABLED,
        ...new Set(
          modelRefs ?? (settings.fallbackModel ? [settings.fallbackModel] : [])
        ),
      ].filter((ref) => ref !== configuredModels.advisor),
      currentOption: settings.fallbackModel ?? FALLBACK_ADVISOR_MODEL_DISABLED,
      keybindings: keybindings ?? getKeybindings(),
      onCancel: done,
      onSelect: (value) =>
        done(value === FALLBACK_ADVISOR_MODEL_DISABLED ? "" : value),
      theme,
      title: "Fallback Advisor model",
      tui,
    }),
});

export const advisorModelWhitelistItem = (
  settings: AdvisorSettings,
  modelRefs: string[] | undefined,
  keybindings: KeybindingsManager | undefined,
  theme: Theme,
  tui: RenderRequester
): SettingItem => ({
  currentValue: settings.modelWhitelist?.length
    ? settings.modelWhitelist.join(", ")
    : "Any model",
  description:
    "Only the exact provider/model references listed here may call the Advisor; an empty list allows every model.",
  id: "modelWhitelist",
  label: "Advisor model whitelist",
  submenu: (_currentValue, done) =>
    new SearchableModelMultiSelector({
      allOptions: [
        ...new Set([...(modelRefs ?? []), ...(settings.modelWhitelist ?? [])]),
      ],
      currentOptions: settings.modelWhitelist ?? [],
      keybindings: keybindings ?? getKeybindings(),
      multiSelect: true,
      onCancel: done,
      onSelect: (values) => done(values.join(",")),
      theme,
      title: "Advisor model whitelist",
      tui,
    }),
});
