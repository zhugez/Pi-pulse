import { Key, matchesKey } from "@earendil-works/pi-tui";
import type {
  Keybindings,
  KeybindingsManager,
  KeyId,
} from "@earendil-works/pi-tui";

// SAFETY: the joined literal is exactly the registered "tui.input.tab" keybinding path.
const TUI_INPUT_TAB: keyof Keybindings = ["tui", "input", "tab"].join(
  "."
) as keyof Keybindings;

export const isShiftTab = (keyData: string): boolean =>
  matchesKey(keyData, Key.shift("tab"));

/** A configured keybinding match, falling back to the default key. */
export const matchesBinding = (
  keybindings: KeybindingsManager,
  keyData: string,
  action: keyof Keybindings,
  fallback: KeyId
): boolean =>
  keybindings.matches(keyData, action) || matchesKey(keyData, fallback);

export const isTabKey = (
  keybindings: KeybindingsManager,
  keyData: string
): boolean =>
  matchesBinding(keybindings, keyData, TUI_INPUT_TAB, Key.tab) &&
  !matchesKey(keyData, Key.shift("tab"));

export const isCancelKey = (
  keybindings: KeybindingsManager,
  keyData: string
): boolean =>
  matchesKey(keyData, Key.escape) ||
  keybindings.matches(keyData, "tui.select.cancel");
