import type { Theme } from "@earendil-works/pi-coding-agent";

import type { MaskedInput } from "../masked-input.ts";

const borderLine = (theme: Theme, width: number) =>
  theme.fg("border", "─".repeat(Math.max(1, width)));

/** Masked Jev API Key entry screen. */
export const renderClassifierKeyEntry = (
  theme: Theme,
  width: number,
  notice: string | undefined,
  keyInput: MaskedInput | undefined,
  failClosedKeyMode: boolean
): string[] => {
  const border = borderLine(theme, width);

  return [
    border,
    theme.fg("accent", theme.bold("Jev API Key")),
    "",
    notice ?? "Enter a new TypeSafe Jev API key:",
    `  ${keyInput?.render(Math.max(1, width - 4))[0] ?? ""}`,
    "",
    failClosedKeyMode
      ? "Key restore failed. Re-enter and verify a valid Jev key."
      : "Enter to verify · Esc to cancel",
    border,
  ];
};

/** Searchable classifier list screen; `searchLine` is undefined while loading. */
export const renderClassifierList = (
  theme: Theme,
  width: number,
  searchLine: string | undefined,
  notice: string | undefined,
  rows: string[]
): string[] => {
  const border = borderLine(theme, width);

  return [
    border,
    theme.fg("accent", theme.bold("Jev classifier")),
    "",
    searchLine === undefined
      ? "Loading Pi classifier catalog…"
      : `Search: ${searchLine}`,
    ...(notice ? [notice] : []),
    ...rows.slice(0, 10),
    "",
    "↑/↓ move · Enter select · Esc cancel",
    border,
  ];
};
