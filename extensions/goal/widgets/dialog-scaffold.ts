import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { BOX_PADDING, wrapLimited, type PanelTheme } from "../../shared/ui/index.ts";

/** Goal confirmation dialogs stay this narrow on wide terminals. */
export const DIALOG_MAX_WIDTH = 64;

/** The Nerd Font chevron that marks the selected row in goal dialogs. */
export const SELECTED_MARK = "\uf054";

/** One row per choice, with the description of the selected one below it. */
export function choiceRows(
	choices: readonly { label: string; description: string }[],
	selectedIndex: number,
	boxWidth: number,
	theme: PanelTheme,
	color: ThemeColor,
): string[] {
	return choices.flatMap(({ label, description }, index) => {
		if (index !== selectedIndex) return [`  ${label}`];
		const details = wrapLimited(description, boxWidth - BOX_PADDING - 2, 2);
		return [theme.fg(color, `${SELECTED_MARK} ${label}`), ...details.map((row) => `  ${theme.fg("dim", row)}`)];
	});
}
