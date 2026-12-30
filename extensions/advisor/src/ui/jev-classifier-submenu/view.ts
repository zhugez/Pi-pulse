import type { Theme } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Input } from "@earendil-works/pi-tui";

import {
  BOX_PADDING,
  boxHints,
  boxTitle,
  CHARM,
  renderBox,
  searchRow,
} from "../../../../shared/ui/index.ts";
import type { MaskedInput } from "../masked-input.ts";

const classifierBox = (
  title: string,
  rows: string[],
  hints: string[],
  width: number,
  theme: Theme
) =>
  renderBox(
    [{ label: boxTitle(CHARM.heart, title, theme), rows }],
    theme.fg("dim", boxHints(hints, width)),
    width,
    theme,
    "borderAccent"
  );

/** Masked Jev API Key entry screen. */
export const renderClassifierKeyEntry = (
  theme: Theme,
  width: number,
  notice: string | undefined,
  keyInput: MaskedInput | undefined,
  failClosedKeyMode: boolean
): string[] => {
  const inner = Math.max(1, width - BOX_PADDING);

  const rows = [
    ...wrapTextWithAnsi(
      theme.fg("muted", notice ?? "Enter a new TypeSafe Jev API key:"),
      inner
    ),
    "",
    `${theme.fg("accent", ">")} ${keyInput?.render(Math.max(1, inner - 2))[0] ?? ""}`,
  ];

  if (failClosedKeyMode) {
    rows.push(
      "",
      ...wrapTextWithAnsi(
        theme.fg(
          "error",
          "Key restore failed. Re-enter and verify a valid Jev key."
        ),
        inner
      )
    );
  }

  return classifierBox(
    "Jev API Key",
    rows,
    failClosedKeyMode ? ["enter verify"] : ["enter verify", "esc cancel"],
    width,
    theme
  );
};

/** Searchable classifier list screen; `search` is undefined while loading. */
export const renderClassifierList = (
  theme: Theme,
  width: number,
  search: Input | undefined,
  notice: string | undefined,
  rows: string[]
): string[] => {
  const inner = Math.max(1, width - BOX_PADDING);

  return classifierBox(
    "Jev classifier",
    [
      search
        ? searchRow(search, inner, theme)
        : theme.fg("muted", "Loading Pi classifier catalog…"),
      ...(notice ? wrapTextWithAnsi(theme.fg("muted", notice), inner) : []),
      "",
      ...rows.slice(0, 10),
    ],
    ["↑↓ move", "enter select", "esc cancel"],
    width,
    theme
  );
};
