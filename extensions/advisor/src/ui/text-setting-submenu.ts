import { Input, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, Focusable } from "@earendil-works/pi-tui";

import {
  BOX_PADDING,
  boxHints,
  boxTitle,
  CHARM,
  renderBox,
} from "../../../shared/ui/index.ts";
import type { TextSettingSubmenuOptions } from "./types.ts";

/** Small inline editor used by SettingsList for the two free-form settings. */
export class TextSettingSubmenu implements Component, Focusable {
  private readonly input = new Input();
  private readonly options: TextSettingSubmenuOptions;
  private _focused = true;
  private error: string | undefined;

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.input.focused = value;
  }

  constructor(options: TextSettingSubmenuOptions) {
    this.options = options;
    this.input.setValue(options.initial);
    this.input.focused = true;
    this.input.onSubmit = (value) => {
      const result = options.onSubmit(value);

      if (result.error) {
        this.error = result.error;
        options.tui.requestRender();

        return;
      }

      this.error = undefined;
      options.onCancel(result.value);
    };

    this.input.onEscape = () => options.onCancel();
  }

  invalidate(): void {
    this.input.invalidate();
  }

  render(width: number): string[] {
    const { theme } = this.options;
    const inner = Math.max(1, width - BOX_PADDING);

    const rows = [
      ...wrapTextWithAnsi(theme.fg("muted", this.options.description), inner),
      "",
      this.input.render(inner)[0] ?? "",
    ];

    if (this.error) {
      rows.push(...wrapTextWithAnsi(theme.fg("error", this.error), inner));
    }

    return renderBox(
      [{ label: boxTitle(CHARM.heart, this.options.title, theme), rows }],
      theme.fg("dim", boxHints(["enter apply", "esc cancel"], width)),
      width,
      theme,
      "borderAccent"
    );
  }

  handleInput(keyData: string): void {
    const before = this.input.getValue();
    this.input.handleInput(keyData);

    // A failed submit leaves the error visible; the first value change clears it.
    if (this.error && this.input.getValue() !== before) {
      this.error = undefined;
    }
  }
}
