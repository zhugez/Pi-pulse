import type { Theme } from "@earendil-works/pi-coding-agent";
import type { SettingItem } from "@earendil-works/pi-tui";

import { isValidAdvisorToolPolicies } from "../../config/validation.ts";
import { numericValues, withCurrentValue } from "../settings-formatting.ts";
import { TextSettingSubmenu } from "../text-setting-submenu.ts";
import type { AdvisorSettings, RenderRequester } from "../types.ts";
import { toggle } from "./basic-items.ts";

export const contextDisclosureItems = (
  settings: AdvisorSettings,
  theme: Theme,
  tui: RenderRequester
): SettingItem[] => [
  {
    currentValue: String(settings.toolResultMaxLines ?? 2000),
    description: "Maximum lines included from a tool result.",
    id: "toolResultMaxLines",
    label: "Tool result lines",
    values: numericValues(
      settings.toolResultMaxLines ?? 2000,
      [0, 500, 1000, 2000, 5000, 10_000]
    ),
  },
  {
    currentValue: String(settings.toolResultMaxBytes ?? 50 * 1024),
    description: "Maximum bytes included from a tool result.",
    id: "toolResultMaxBytes",
    label: "Tool result bytes",
    values: numericValues(settings.toolResultMaxBytes ?? 50 * 1024, [
      0,
      10 * 1024,
      50 * 1024,
      100 * 1024,
      500 * 1024,
    ]),
  },
  toggle(
    "redactSecrets",
    "Redact common secrets",
    "Redact common credential patterns before Advisor calls.",
    settings.redactSecrets,
    false
  ),
  toggle(
    "agentsMdContext",
    "AGENTS.md context",
    "Include trusted project and global AGENTS.md rules in Advisor calls.",
    settings.agentsMdContext,
    true
  ),
  {
    currentValue: settings.gitContext ?? "summary",
    description: "How much repository context is shared with the Advisor.",
    id: "gitContext",
    label: "Repository context",
    values: withCurrentValue(settings.gitContext ?? "summary", [
      "off",
      "summary",
      "full",
    ]),
  },
  {
    currentValue: String(settings.gitContextMaxChars ?? 20_000),
    description: "Maximum repository context characters included.",
    id: "gitContextMaxChars",
    label: "Repository context chars",
    values: numericValues(
      settings.gitContextMaxChars ?? 20_000,
      [0, 5000, 10_000, 20_000, 50_000, 100_000]
    ),
  },
  {
    currentValue: Object.keys(settings.toolPolicies ?? {}).length
      ? "Configured"
      : "All tools: full",
    description:
      "Choose which tools are shared in full, summarized, or excluded.",
    id: "toolPolicies",
    label: "Tool disclosure policies",
    submenu: (_currentValue, done) =>
      new TextSettingSubmenu({
        description:
          'Enter a JSON object with "full", "summary", or "exclude" values.',
        initial: JSON.stringify(settings.toolPolicies ?? {}),
        onCancel: done,
        onSubmit: (value) => {
          let parsed: unknown;

          try {
            parsed = JSON.parse(value || "{}");
          } catch {
            return { error: "Enter a valid JSON object." };
          }

          if (!isValidAdvisorToolPolicies(parsed)) {
            return {
              error:
                "Use non-empty tool names with full, summary, or exclude values.",
            };
          }

          return { value: JSON.stringify(parsed) };
        },
        theme,
        title: "Tool disclosure policies",
        tui,
      }),
  },
  toggle(
    "trackedFileContent",
    "Tracked file content",
    "Allow tracked file contents to be sent with Advisor context.",
    settings.trackedFileContent,
    false
  ),
  toggle(
    "untrackedContent",
    "Untracked file content",
    "Allow untracked file contents to be sent with Advisor context.",
    settings.untrackedContent,
    false
  ),
  toggle(
    "outcomeLogging",
    "Outcome logging (global)",
    "Allow anonymized Advisor outcomes to be logged globally.",
    settings.outcomeLogging,
    false
  ),
];
