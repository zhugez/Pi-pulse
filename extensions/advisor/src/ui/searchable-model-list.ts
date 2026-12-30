import type { Theme } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, visibleWidth } from "@earendil-works/pi-tui";
import type {
  Component,
  Focusable,
  Keybindings,
  KeybindingsManager,
} from "@earendil-works/pi-tui";

import {
  BOX_PADDING,
  boxHints,
  boxTitle,
  CHARM,
  ellipsize,
  PATH_HEAD_SHARE,
  renderBox,
} from "../../../shared/ui/index.ts";
import type { RenderRequester } from "./types.ts";

/** Below this row width the search label gives its columns to the input. */
const MIN_WIDTH_FOR_SEARCH_LABEL = 24;

interface SearchableModelListOptions {
  allOptions: string[];
  currentOptions: string[];
  keybindings: KeybindingsManager;
  multiSelect: boolean;
  onCancel: () => void;
  onSelect: (values: string[]) => void;
  theme: Theme;
  title: string;
  tui: RenderRequester;
}

export class SearchableModelList implements Component, Focusable {
  private readonly tui: RenderRequester;
  private readonly searchInput: Input;
  private readonly allOptions: string[];
  private readonly currentOption: string | undefined;
  private readonly multiSelect: boolean;
  private readonly selected = new Set<string>();
  private filteredOptions: string[];
  private selectedIndex = 0;
  private readonly title: string;
  private readonly onSelect: (values: string[]) => void;
  private readonly onCancel: () => void;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private _focused = false;

  get focused(): boolean {
    return this._focused;
  }
  set focused(val: boolean) {
    this._focused = val;
    this.searchInput.focused = val;
  }

  constructor(options: SearchableModelListOptions) {
    this.multiSelect = options.multiSelect;
    this.tui = options.tui;
    this.title = options.title;
    const [requestedCurrentOption] = options.currentOptions;
    this.currentOption =
      !this.multiSelect &&
      requestedCurrentOption &&
      options.allOptions.includes(requestedCurrentOption)
        ? requestedCurrentOption
        : undefined;
    let allOptions: string[];

    if (this.multiSelect) {
      allOptions = [...new Set(options.allOptions)].toSorted((left, right) =>
        left.localeCompare(right)
      );
    } else if (this.currentOption) {
      allOptions = [
        this.currentOption,
        ...options.allOptions.filter((item) => item !== this.currentOption),
      ];
    } else {
      allOptions = [...options.allOptions];
    }

    this.allOptions = allOptions;

    if (this.multiSelect) {
      for (const value of options.currentOptions) {
        if (this.allOptions.includes(value)) {
          this.selected.add(value);
        }
      }
    }

    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.onSelect = options.onSelect;
    this.onCancel = options.onCancel;
    this.searchInput = new Input();
    this.filteredOptions = this.allOptions;
  }

  invalidate(): void {
    this.searchInput.invalidate();
  }

  render(width: number): string[] {
    const { theme } = this;
    const inner = width - BOX_PADDING;
    const searchLabel =
      inner < MIN_WIDTH_FOR_SEARCH_LABEL
        ? ""
        : `${theme.fg("borderAccent", CHARM.sparkle)} ${theme.fg("accent", "Search")} `;
    const [input = ""] = this.searchInput.render(
      Math.max(1, inner - visibleWidth(searchLabel))
    );
    const rows = [searchLabel + input, ""];

    const maxVisible = 10;
    const total = this.filteredOptions.length;

    if (total === 0) {
      rows.push(theme.fg("muted", "No matching models found."));
    } else {
      const startIndex = Math.max(
        0,
        Math.min(
          this.selectedIndex - Math.floor(maxVisible / 2),
          total - maxVisible
        )
      );

      const endIndex = Math.min(startIndex + maxVisible, total);

      for (let i = startIndex; i < endIndex; i += 1) {
        rows.push(this.renderOption(this.filteredOptions[i], i, inner));
      }
    }

    const position = `${total === 0 ? 0 : this.selectedIndex + 1}/${total}`;
    const stats = this.multiSelect
      ? ` · ${position} · ${this.selected.size} selected`
      : ` · ${position}`;
    const label =
      boxTitle(CHARM.heart, this.title, theme) + theme.fg("dim", stats);
    const hints = this.multiSelect
      ? ["↑↓ move", "space toggle", "enter apply", "esc cancel"]
      : ["↑↓ move", "enter select", "esc cancel"];

    return renderBox(
      [{ label, rows }],
      theme.fg("dim", boxHints(hints, width)),
      width,
      theme,
      "borderAccent"
    );
  }

  handleInput(keyData: string): void {
    if (this.matchesAction(keyData, "tui.select.up", "\u001B[A")) {
      this.moveSelection(-1);

      return;
    }

    if (this.matchesAction(keyData, "tui.select.down", "\u001B[B")) {
      this.moveSelection(1);

      return;
    }

    if (this.multiSelect && keyData === " ") {
      const item = this.filteredOptions[this.selectedIndex];

      if (item) {
        if (this.selected.has(item)) {
          this.selected.delete(item);
        } else {
          this.selected.add(item);
        }
      }

      this.tui.requestRender();

      return;
    }

    if (
      this.matchesAction(keyData, "tui.select.confirm", "\n") ||
      keyData === "\r"
    ) {
      if (this.multiSelect) {
        this.onSelect(
          this.allOptions.filter((item) => this.selected.has(item))
        );
      } else {
        const selectedOption = this.filteredOptions[this.selectedIndex];

        if (selectedOption !== undefined) {
          this.onSelect([selectedOption]);
        }
      }

      return;
    }

    if (this.matchesAction(keyData, "tui.select.cancel", "\u001B")) {
      this.onCancel();

      return;
    }

    this.searchInput.handleInput(keyData);
    const query = this.searchInput.getValue().trim();
    this.filteredOptions = query
      ? fuzzyFilter(this.allOptions, query, (item) => item)
      : this.allOptions;
    this.selectedIndex = 0;
    this.tui.requestRender();
  }

  private renderOption(item: string, index: number, width: number): string {
    const { theme } = this;
    const checked = this.multiSelect
      ? this.selected.has(item)
      : item === this.currentOption;
    const uncheckedMark = this.multiSelect ? "○" : " ";
    const mark = checked ? "✓" : uncheckedMark;
    // Model IDs differ mostly at the end, so a long one is shortened in the middle.
    const name = ellipsize(item, width - 4, PATH_HEAD_SHARE);

    if (index === this.selectedIndex) {
      return theme.fg("accent", `→ ${mark} ${name}`);
    }

    return `  ${theme.fg(checked ? "success" : "dim", mark)} ${theme.fg("text", name)}`;
  }

  private matchesAction(
    keyData: string,
    action: keyof Keybindings,
    fallback: string
  ) {
    return this.keybindings.matches(keyData, action) || keyData === fallback;
  }

  private moveSelection(direction: -1 | 1) {
    if (this.filteredOptions.length > 0) {
      const lastIndex = this.filteredOptions.length - 1;
      const nextIndex = this.selectedIndex + direction;

      if (nextIndex < 0) {
        this.selectedIndex = lastIndex;
      } else if (nextIndex > lastIndex) {
        this.selectedIndex = 0;
      } else {
        this.selectedIndex = nextIndex;
      }
    }

    this.tui.requestRender();
  }
}
