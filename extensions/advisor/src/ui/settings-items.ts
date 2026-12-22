import type { Theme } from "@earendil-works/pi-coding-agent";
import type { SettingItem } from "@earendil-works/pi-tui";

import type { JevClassifierKeySnapshot } from "../jev/classifier-key-store.ts";
import {
  contextDescription,
  currentContextLabel,
  currentEffort,
  maxCallValues,
  numericValues,
  settingValue,
  TOGGLE_VALUES,
  withCurrentValue,
} from "./settings-formatting.ts";
import { TextSettingSubmenu } from "./text-setting-submenu.ts";
import type {
  AdvisorSettings,
  ContextPreset,
  JevClassifierRegistryAccess,
  JevFilterSelection,
  JevProviderSelection,
  RenderRequester,
} from "./types.ts";
import { advisorFallbackModelItem, advisorModelWhitelistItem } from "./settings-items/model-items.ts";
import { jevItems } from "./settings-items/jev-items.ts";
import { toggle, scoutTimeoutItem } from "./settings-items/basic-items.ts";
import { contextDisclosureItems } from "./settings-items/context-items.ts";
export { advisorFallbackModelItem, advisorModelWhitelistItem };

export interface SettingsItemsOptions {
  effortLevels: string[];
  fallbackModel: SettingItem;
  modelWhitelist: SettingItem;
  presets: ContextPreset[];
  settings: AdvisorSettings;
  jevClassifierRegistry?: JevClassifierRegistryAccess;
  jevKeyDeps?: {
    resolveClassifierKey?: () => Promise<JevClassifierKeySnapshot>;
    persistClassifierKey?: (
      key: string
    ) => Promise<{ ok: boolean; message: string }>;
    restoreClassifierKey?: (
      previous: JevClassifierKeySnapshot
    ) => Promise<boolean>;
  };
  onJevFilter?: (selection: JevFilterSelection) => boolean;
  onJevProvider?: (selection: JevProviderSelection) => boolean;
  theme: Theme;
  tui: RenderRequester;
}

export const createSettingsItems = ({
  effortLevels,
  fallbackModel,
  modelWhitelist,
  presets,
  settings,
  jevClassifierRegistry,
  jevKeyDeps,
  onJevFilter,
  onJevProvider,
  theme,
  tui,
}: SettingsItemsOptions): SettingItem[] => {
  const items: SettingItem[] = [
    {
      currentValue: currentContextLabel(presets, settings.contextMaxChars),
      description: contextDescription(presets, settings.contextMaxChars),
      id: "context",
      label: "Context window",
      values: presets.map((preset) => preset.label),
    },
    {
      currentValue: settingValue(settings.advisorToolsEnabled, true),
      description:
        "Allow the model to call the Advisor tools; /advisor-off disables them across sessions.",
      id: "advisorToolsEnabled",
      label: "Advisor tools",
      values: TOGGLE_VALUES,
    },
    {
      currentValue: settingValue(settings.simpleMode, false),
      description:
        "Keep enabled Advisor tools available on demand without automatic gates or blocks.",
      id: "simpleMode",
      label: "Simple mode",
      values: TOGGLE_VALUES,
    },
    {
      currentValue: settingValue(settings.alwaysOn, false),
      description:
        "Run the Advisor flow automatically for supported agent turns.",
      id: "alwaysOn",
      label: "Always on",
      values: TOGGLE_VALUES,
    },
    fallbackModel,
  ];

  if (settings.simpleMode) {
    items.push(
      modelWhitelist,
      toggle(
        "disableSameModel",
        "Disable same-model Advisor",
        "Skip advice when the active Executor and Advisor use the same provider/model; turn off to allow higher-effort same-model reviews.",
        settings.disableSameModel,
        true
      )
    );

    return items;
  }

  items.push(
    {
      currentValue: currentEffort(settings.effort),
      description: "Reasoning level used for Advisor calls.",
      id: "effort",
      label: "Advisor reasoning",
      values: withCurrentValue(currentEffort(settings.effort), effortLevels),
    },
    modelWhitelist,
    toggle(
      "disableSameModel",
      "Disable same-model Advisor",
      "Skip advice when the active Executor and Advisor use the same provider/model; turn off to allow higher-effort same-model reviews.",
      settings.disableSameModel,
      true
    ),
    toggle(
      "scoutEnabled",
      "Experimental Advisor Scout",
      "Enable the experimental Scout before Advisor calls.",
      settings.scoutEnabled,
      false
    ),
    scoutTimeoutItem(settings),
    toggle(
      "showUsageDetails",
      "Show usage and cost details",
      "Show token usage and cost details in Advisor responses.",
      settings.showUsageDetails,
      true
    ),
    toggle(
      "showUsageFooter",
      "Show usage in footer",
      "Show the current Advisor usage summary in the footer.",
      settings.showUsageFooter,
      false
    ),
    toggle(
      "planGate",
      "Plan gate",
      "Ask the Advisor to review implementation plans.",
      settings.planGate,
      true
    ),
    toggle(
      "failureGate",
      "Failure gate",
      "Ask the Advisor to review repeated failures.",
      settings.failureGate,
      true
    ),
    toggle(
      "completionGate",
      "Completion gate",
      "Ask the Advisor to review work before declaring success.",
      settings.completionGate,
      true
    ),
    toggle(
      "collapseResponses",
      "Collapse long responses",
      "Collapse long Advisor responses in the transcript.",
      settings.collapseResponses,
      false
    ),
    {
      currentValue: settings.customRule || "None",
      description: "Add a rule that triggers Advisor involvement.",
      id: "customRule",
      label: "Custom invocation",
      submenu: (_currentValue, done) =>
        new TextSettingSubmenu({
          description: "Enter a custom invocation rule.",
          initial: settings.customRule || "",
          onCancel: done,
          onSubmit: (value) => ({ value: value.trim() }),
          theme,
          title: "Custom invocation",
          tui,
        }),
    },
    toggle(
      "blockOnBlocked",
      "Block on critical advice",
      "Block the agent when the Advisor returns a critical decision.",
      settings.blockOnBlocked,
      true
    ),
    toggle(
      "autoLoopGate",
      "Automatic loop gate",
      "Ask the Advisor to review repeated equivalent attempts.",
      settings.autoLoopGate,
      true
    ),
    {
      currentValue: `After ${settings.loopThreshold ?? 3} repeats`,
      description: "Number of equivalent attempts before automatic review.",
      id: "loopThreshold",
      label: "Loop threshold",
      values: numericValues(
        settings.loopThreshold ?? 3,
        Array.from({ length: 99 }, (_, index) => index + 2)
      ).map((value) => `After ${value} repeats`),
    },
    {
      currentValue:
        settings.maxCallsPerSession === undefined
          ? "∞"
          : String(settings.maxCallsPerSession),
      description: "Limit automatic Advisor calls in one session.",
      id: "maxCallsPerSession",
      label: "Max Advisor calls/session",
      values: maxCallValues(
        settings.maxCallsPerSession === undefined
          ? "∞"
          : String(settings.maxCallsPerSession)
      ),
    },
    toggle(
      "sessionSummary",
      "Session Advisor Summary",
      "Show a local summary when the session ends.",
      settings.sessionSummary,
      false
    ),
    {
      currentValue: settings.failureMode ?? "block-session",
      description: "Choose what an Advisor gate blocks. Without a verdict, block-session blocks only the repeated call.",
      id: "failureMode",
      label: "Gate failure mode",
      values: withCurrentValue(settings.failureMode ?? "block-session", [
        "block-session",
        "block-tool",
        "warn-and-continue",
      ]),
    },
    toggle(
      "herdrIntegration",
      "Herdr integration",
      "Send Advisor activity to the optional Herdr integration.",
      settings.herdrIntegration,
      true
    ),
    ...contextDisclosureItems(settings, theme, tui),
    ...jevItems(
      settings,
      theme,
      tui,
      jevClassifierRegistry,
      jevKeyDeps,
      onJevFilter,
      onJevProvider
    )
  );

  return items;
};
