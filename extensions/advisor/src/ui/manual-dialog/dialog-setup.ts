import type { Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme } from "@earendil-works/pi-tui";

import { clampGitContextLevel, GIT_CONTEXT_LEVELS } from "../../git.ts";
import type { GitContextLevel } from "../../git.ts";
import type { ManualAdvisorFocus } from "../types.ts";

export interface ManualDialogState {
  completed: boolean;
  focused: boolean;
  submitting: boolean;
}

export function manualDialogEditorTheme(theme: Theme): EditorTheme {
  return {
    borderColor: (text) => theme.fg("border", text),
    selectList: {
      description: (text) => theme.fg("muted", text),
      noMatch: (text) => theme.fg("warning", text),
      scrollInfo: (text) => theme.fg("dim", text),
      selectedPrefix: (text) => theme.fg("accent", text),
      selectedText: (text) => theme.fg("accent", text),
    },
  };
}

// Show the configured default first, followed by progressively narrower
// choices. That makes Down do the useful thing from the initial selection
// while the configured level remains the hard ceiling.
export function manualDialogGitLevels(
  gitContext: GitContextLevel
): GitContextLevel[] {
  return GIT_CONTEXT_LEVELS.filter(
    (level) => clampGitContextLevel(level, gitContext) === level
  ).toReversed();
}

const MANUAL_DIALOG_FOCUS_ORDER: ManualAdvisorFocus[] = [
  "editor",
  "git",
  "actions",
];

export function nextManualDialogFocus(
  current: ManualAdvisorFocus,
  direction: -1 | 1
): ManualAdvisorFocus {
  const targets = MANUAL_DIALOG_FOCUS_ORDER;
  const index = targets.indexOf(current);
  return targets[(index + direction + targets.length) % targets.length];
}
