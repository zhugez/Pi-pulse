import type { Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import type { goalDialogControls } from "../../goal-dialog-controls.ts";
import { computeDialogLineLimit } from "../dialog-fit.ts";
import type { QuestionnaireDialogFrame } from "../dialog-render.ts";

export function questionnaireEditorTheme(theme: Theme): EditorTheme {
	return {
		borderColor: (s) => theme.fg("accent", s),
		selectList: {
			selectedPrefix: (t) => theme.fg("accent", t),
			selectedText: (t) => theme.fg("accent", t),
			description: (t) => theme.fg("muted", t),
			scrollInfo: (t) => theme.fg("dim", t),
			noMatch: (t) => theme.fg("warning", t),
		},
	};
}

/**
 * Terminal-height bound: the dialog renders in the editor slot, so the opened
 * frame height is (pre-dialog frame - 1) + dialog lines. Bound the dialog so
 * the frame never exceeds the terminal height — without this, closing a dialog
 * taller than the terminal triggers pi-tui's generic shrink full-render
 * (\x1b[2J\x1b[H\x1b[3J), erasing terminal scrollback and yanking the viewport
 * so the window takes ~10s to scroll back to the bottom. The slice keeps
 * the question and the actionable options/footer in view (see
 * fitDialogLines); content that fits renders exactly as the
 * pre-regression (383ae52) UI. Only applies with real TUI dimensions.
 */
export function questionnaireDialogLineLimit(tui: TUI): number | undefined {
	const tuiInfo = tui as unknown as { terminal?: { rows?: number }; previousLines?: string[] };
	return computeDialogLineLimit({ terminalRows: tuiInfo.terminal?.rows, baseFrameLines: tuiInfo.previousLines?.length });
}

/**
 * §options-scroll viewport keys (select-mode question tabs AND the
 * submit summary): page and line scroll without moving the selection.
 * Returns true when `data` was a scroll key and `frame` was updated.
 */
export function applyQuestionnaireScrollKey(controls: ReturnType<typeof goalDialogControls>, data: string, frame: QuestionnaireDialogFrame, maxDialogLines: number | undefined): boolean {
	const page = Math.max(1, (maxDialogLines ?? 10) - 1);
	if (controls.matches(data, "pageUp")) frame.scrollTop -= page;
	else if (controls.matches(data, "pageDown")) frame.scrollTop += page;
	else if (controls.matches(data, "scrollUp")) frame.scrollTop -= 1;
	else if (controls.matches(data, "scrollDown")) frame.scrollTop += 1;
	else return false;
	frame.needsFollow = false;
	return true;
}
