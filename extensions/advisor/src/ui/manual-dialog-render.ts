import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import {
  BOX_PADDING,
  boxHints,
  boxTitle,
  CHARM,
  renderBox,
} from "../../../shared/ui/index.ts";
import type { GitContextLevel } from "../git.ts";
import type { ManualAdvisorDialogView } from "./types.ts";

const MANUAL_GIT_CONTEXT_COPY: Record<
  GitContextLevel,
  { description: string; label: string }
> = {
  full: { description: "summary plus patch", label: "Full" },
  off: { description: "no Git data", label: "None" },
  summary: { description: "changed paths and status", label: "Summary" },
};

const FOCUS_HINTS: Record<ManualAdvisorDialogView["focusTarget"], string[]> = {
  actions: ["←→ choose", "enter/space activate", "tab focus", "esc cancel"],
  editor: [
    "enter submit",
    "shift+enter newline",
    "tab focus",
    "esc cancel",
  ],
  git: ["↑↓/space choose", "enter next", "tab focus", "esc cancel"],
};

export const renderManualAdvisorDialog = (
  view: ManualAdvisorDialogView
): string[] => {
  const {
    actionIndex,
    editorLines,
    focusTarget,
    gitContext,
    gitIndex,
    gitLevels,
    renderWidth,
    theme,
  } = view;

  const contentWidth = renderWidth - BOX_PADDING;

  const wrapped = (text: string, color: "accent" | "text" | "muted" | "dim") =>
    wrapTextWithAnsi(theme.fg(color, text), Math.max(1, contentWidth - 2)).map(
      (line) => `  ${line}`
    );

  const editorFocus =
    focusTarget === "editor" ? theme.fg("accent", "▸ ") : "  ";

  const message = [
    `${editorFocus}${theme.bold("Message for Advisor (optional)")}`,
    ...editorLines,
    "",
    ...wrapped(
      "Automatic context follows your settings: conversation history, tool disclosure, project preferences, redaction, and configured limits remain unchanged.",
      "muted"
    ),
    ...wrapped(
      "This dialog does not expose drafts or explicit file handoff controls.",
      "dim"
    ),
    ...wrapped(
      "Git None only withholds repository data; it does not remove configured conversation history.",
      "dim"
    ),
  ];

  const gitOptions = gitLevels.flatMap((level, index) => {
    const copy = MANUAL_GIT_CONTEXT_COPY[level];
    const selected = index === gitIndex;
    const focus = focusTarget === "git" && selected ? "▸ " : "  ";

    return wrapped(
      `${focus}${selected ? "●" : "○"} ${copy.label} — ${copy.description}`,
      selected ? "accent" : "text"
    );
  });

  const buttons = ["[Submit]", "[Cancel]"]
    .map((label, index) =>
      focusTarget === "actions" && index === actionIndex
        ? theme.fg("accent", theme.bold(`▸ ${label}`))
        : `  ${theme.fg("text", label)}`
    )
    .join("  ");

  const buttonOffset = Math.max(
    0,
    Math.floor((contentWidth - visibleWidth(buttons)) / 2)
  );

  return renderBox(
    [
      { label: boxTitle(CHARM.heart, "Ask Advisor", theme), rows: message },
      {
        label:
          boxTitle(
            focusTarget === "git" ? "▸" : CHARM.sparkle,
            "Git repository context",
            theme
          ) +
          theme.fg(
            "dim",
            ` · max: ${MANUAL_GIT_CONTEXT_COPY[gitContext].label}`
          ),
        rows: [...gitOptions, "", " ".repeat(buttonOffset) + buttons],
      },
    ],
    theme.fg("dim", boxHints(FOCUS_HINTS[focusTarget], renderWidth)),
    renderWidth,
    theme,
    "borderAccent"
  );
};
