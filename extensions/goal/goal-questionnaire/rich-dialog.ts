import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Editor, type EditorTheme, type TUI } from "@earendil-works/pi-tui";
import type { goalDialogControls } from "../goal-dialog-controls.ts";
import { computeDialogLineLimit } from "./dialog-fit.ts";
import { renderQuestionnaireDialog, type QuestionnaireDialogFrame, type QuestionnaireDialogOption, type TaskPresentation } from "./dialog-render.ts";
import type { GoalQuestionnaireAnswer, GoalQuestionnaireQuestion, GoalQuestionnaireResult } from "./questionnaire-model.ts";

export interface RichQuestionnaireDialogArgs {
	ctx: ExtensionContext;
	tui: TUI;
	theme: Theme;
	done: (result: GoalQuestionnaireResult | undefined) => void;
	questions: GoalQuestionnaireQuestion[];
	auditorToggleInit?: { defaultEnabled: boolean };
	controls: ReturnType<typeof goalDialogControls>;
	taskPresentation: TaskPresentation;
}

/** Single-dialog questionnaire component for hosts that render TUI components. */
export function createRichQuestionnaireDialog({ ctx, tui, theme, done, questions, auditorToggleInit, controls, taskPresentation }: RichQuestionnaireDialogArgs) {
	const isMulti = questions.length > 1;
	const totalTabs = questions.length + 1;
	// Suppress hardware cursor during dialog to reduce TUI auto-scroll
	// (the TUI render loop runs at ~60fps and writes ANSI cursor positioning
	// sequences every cycle, which can cause terminal viewport snapping).
	const wasHardwareCursorShown = tui.getShowHardwareCursor();
	tui.setShowHardwareCursor(false);
	// Pause pi's working spinner for the dialog duration: its ~80ms
	// re-renders write output while the user is scrolled up reading the
	// proposal, which snaps the terminal viewport back to the bottom
	// ("terminal scrolls back down after X seconds"). Restored on close.
	ctx.ui.setWorkingVisible(false);
	// Terminal-height bound: the dialog renders in the editor slot, so the opened
	// frame height is (pre-dialog frame - 1) + dialog lines. Bound the dialog so
	// the frame never exceeds the terminal height — without this, closing a dialog
	// taller than the terminal triggers pi-tui's generic shrink full-render
	// (\x1b[2J\x1b[H\x1b[3J), erasing terminal scrollback and yanking the viewport
	// so the window takes ~10s to scroll back to the bottom. The slice keeps
	// the question and the actionable options/footer in view (see
	// fitDialogLines); content that fits renders exactly as the
	// pre-regression (383ae52) UI. Only applies with real TUI dimensions.
	const tuiInfo = tui as unknown as { terminal?: { rows?: number }; previousLines?: string[] };
	const terminalRows = tuiInfo.terminal?.rows;
	const baseFrame = tuiInfo.previousLines?.length;
	const maxDialogLines = computeDialogLineLimit({ terminalRows, baseFrameLines: baseFrame });
	let currentTab = 0;
	let optionIndex = 0;
	let inputMode = false;
	let inputQuestionId: string | null = null;
	// Focusable container state: the TUI sets `focused` when the dialog has
	// focus; we propagate it to the embedded Editor while in input mode so
	// the editor emits CURSOR_MARKER and the hardware cursor is positioned
	// for IME input (pi docs/tui.md — Focusable Interface).
	let dialogFocused = false;
	let cachedLines: string[] | undefined;
	let cachedWidth: number | undefined;
	const frame: QuestionnaireDialogFrame = { optionsStartIndex: -1, questionBlockEnd: -1, scrollTop: 0, needsFollow: false, optionRanges: [] };
	let auditorEnabled = auditorToggleInit?.defaultEnabled ?? true;
	const answers = new Map<string, GoalQuestionnaireAnswer>();
	const drafts = new Map<string, string>();

	const editorTheme: EditorTheme = {
		borderColor: (s) => theme.fg("accent", s),
		selectList: {
			selectedPrefix: (t) => theme.fg("accent", t),
			selectedText: (t) => theme.fg("accent", t),
			description: (t) => theme.fg("muted", t),
			scrollInfo: (t) => theme.fg("dim", t),
			noMatch: (t) => theme.fg("warning", t),
		},
	};
	const editor = new Editor(tui, editorTheme);

	function refresh() {
		cachedLines = undefined;
		tui.requestRender();
	}

	function submit(cancelled: boolean) {
		// Restore hardware cursor now that the dialog is closing
		tui.setShowHardwareCursor(wasHardwareCursorShown);
		// Resume pi's working spinner (the agent run is still active until agent_end).
		ctx.ui.setWorkingVisible(true);
		const ordered = questions.map((q) => answers.get(q.id)).filter((a): a is GoalQuestionnaireAnswer => !!a);
		done({ questions, answers: ordered, cancelled, auditorEnabled: auditorToggleInit ? auditorEnabled : undefined });
	}

	function currentQuestion(): GoalQuestionnaireQuestion | undefined {
		return questions[currentTab];
	}

	function displayOptions(): QuestionnaireDialogOption[] {
		const q = currentQuestion();
		if (!q) return [];
		const opts: QuestionnaireDialogOption[] = q.options.map((label) => ({ label }));
		if (q.allowCustom !== false) opts.push({ label: "Write your own answer...", isCustom: true });
		return opts;
	}

	function allAnswered(): boolean {
		return questions.every((q) => answers.has(q.id));
	}

	function enterQuestion(q: GoalQuestionnaireQuestion) {
		const existing = answers.get(q.id);
		const draft = drafts.get(q.id);
		// §options-scroll: start each question tab from the top.
		frame.scrollTop = 0;
		frame.needsFollow = false;
		if (q.options.length === 0) {
			inputMode = true;
			inputQuestionId = q.id;
			editor.setText(draft ?? (existing?.wasCustom ? existing.answer : ""));
			// Anchor the editor while the dialog has focus (see enterInputMode).
			editor.focused = dialogFocused;
			tui.setShowHardwareCursor(dialogFocused);
		} else if (existing?.wasCustom) {
			optionIndex = q.options.length;
		} else if (existing && !existing.wasCustom) {
			const idx = q.options.indexOf(existing.answer);
			optionIndex = idx >= 0 ? idx : 0;
		} else {
			optionIndex = q.recommended ?? 0;
		}
	}

	function enterSubmitTab() {
		// §options-scroll: the submit summary also opens from the top.
		optionIndex = 0;
		frame.scrollTop = 0;
		frame.needsFollow = false;
	}

	function advanceAfterAnswer() {
		if (!isMulti) {
			submit(false);
			return;
		}
		if (currentTab < questions.length - 1) currentTab++;
		else currentTab = questions.length;
		const nextQ = currentQuestion();
		if (nextQ) enterQuestion(nextQ);
		else enterSubmitTab();
		refresh();
	}

	function saveAnswer(qId: string, value: string, wasCustom: boolean) {
		const q = questions.find((qq) => qq.id === qId);
		answers.set(qId, { id: qId, question: q?.question ?? qId, answer: value, wasCustom });
	}

	/**
	 * Activate the answer editor for a question: position the hardware
	 * cursor and mark the Editor focused (emits CURSOR_MARKER for IME).
	 */
	function enterInputMode(qId: string) {
		inputMode = true;
		inputQuestionId = qId;
		const draft = drafts.get(qId);
		const existing = answers.get(qId);
		editor.setText(draft ?? (existing?.wasCustom ? existing.answer : ""));
		editor.focused = dialogFocused;
		tui.setShowHardwareCursor(dialogFocused);
	}

	/** Deactivate the answer editor: release the cursor and clear the editor. */
	function leaveInputMode() {
		inputMode = false;
		inputQuestionId = null;
		editor.focused = false;
		tui.setShowHardwareCursor(false);
		editor.setText("");
	}

	editor.onSubmit = (value) => {
		if (!inputQuestionId) return;
		const trimmed = value.trim();
		if (!trimmed) {
			refresh();
			return;
		}
		drafts.delete(inputQuestionId);
		saveAnswer(inputQuestionId, trimmed, true);
		leaveInputMode();
		advanceAfterAnswer();
	};

	function exitEditor() {
		if (inputQuestionId) {
			const text = editor.getText();
			if (text.trim()) drafts.set(inputQuestionId, text);
			else drafts.delete(inputQuestionId);
		}
		leaveInputMode();
	}

	enterQuestion(questions[0]!);

	function handleInput(data: string) {
		if (inputMode) {
			if (controls.cancelEditing(data)) {
				const q = currentQuestion();
				if (q && q.options.length === 0 && !isMulti) submit(true);
				else {
					exitEditor();
					refresh();
				}
				return;
			}
			if (isMulti && (controls.matches(data, "next", true) || controls.matches(data, "previous", true))) {
				exitEditor();
				currentTab = controls.matches(data, "next", true) ? (currentTab + 1) % totalTabs : (currentTab - 1 + totalTabs) % totalTabs;
				const nextQ = currentQuestion();
				if (nextQ) enterQuestion(nextQ);
				else enterSubmitTab();
				refresh();
				return;
			}
			editor.handleInput(data);
			refresh();
			return;
		}

		const q = currentQuestion();
		const opts = displayOptions();

		if (isMulti) {
			if (controls.matches(data, "next")) {
				currentTab = (currentTab + 1) % totalTabs;
				const nextQ = currentQuestion();
				if (nextQ) enterQuestion(nextQ);
				else enterSubmitTab();
				refresh();
				return;
			}
			if (controls.matches(data, "previous")) {
				currentTab = (currentTab - 1 + totalTabs) % totalTabs;
				const nextQ = currentQuestion();
				if (nextQ) enterQuestion(nextQ);
				else enterSubmitTab();
				refresh();
				return;
			}
		}

		// §options-scroll viewport keys (select-mode question tabs AND the
		// submit summary): page and line scroll without moving the selection.
		// Handled before the submit-tab early return so the summary scrolls
		// too. ↑/↓ still select and auto-follow into view on the next render.
		if (controls.matches(data, "pageUp")) {
			frame.scrollTop -= Math.max(1, (maxDialogLines ?? 10) - 1);
			frame.needsFollow = false;
			refresh();
			return;
		}
		if (controls.matches(data, "pageDown")) {
			frame.scrollTop += Math.max(1, (maxDialogLines ?? 10) - 1);
			frame.needsFollow = false;
			refresh();
			return;
		}
		if (controls.matches(data, "scrollUp")) {
			frame.scrollTop -= 1;
			frame.needsFollow = false;
			refresh();
			return;
		}
		if (controls.matches(data, "scrollDown")) {
			frame.scrollTop += 1;
			frame.needsFollow = false;
			refresh();
			return;
		}

		if (currentTab === questions.length) {
			if (controls.matches(data, "confirm") && allAnswered()) submit(false);
			else if (controls.matches(data, "cancel")) submit(true);
			return;
		}

		if (controls.matches(data, "up")) {
			optionIndex = Math.max(0, optionIndex - 1);
			frame.needsFollow = true; // §options-scroll: keep the selection visible
			refresh();
			return;
		}
		if (controls.matches(data, "down")) {
			optionIndex = Math.min(opts.length - 1, optionIndex + 1);
			frame.needsFollow = true;
			refresh();
			return;
		}

		// Auditor toggle hotkey
		if (controls.matches(data, "toggleAuditor") && auditorToggleInit) {
			auditorEnabled = !auditorEnabled;
			refresh();
			return;
		}

		if (controls.matches(data, "confirm") && q) {
			if (q.options.length === 0 || opts[optionIndex]?.isCustom) {
				enterInputMode(q.id);
				refresh();
				return;
			}
			const opt = opts[optionIndex];
			if (opt) {
				saveAnswer(q.id, opt.label, false);
				advanceAfterAnswer();
			}
			return;
		}

		if (controls.matches(data, "cancel")) submit(true);
	}

	function render(width: number): string[] {
		if (cachedLines && cachedWidth === width) return cachedLines;
		cachedWidth = width;
		const lines = renderQuestionnaireDialog({ theme, controls, editor, taskPresentation, questions, answers, q: currentQuestion(), opts: displayOptions(), currentTab, optionIndex, inputMode, isMulti, auditorToggleInit, auditorEnabled, allAnswered, maxDialogLines, frame }, width);
		cachedLines = lines;
		return lines;
	}

	return {
		render,
		invalidate: () => { cachedLines = undefined; },
		handleInput,
		// Focusable (pi docs/tui.md): propagate focus to the embedded Editor
		// so it emits CURSOR_MARKER and the hardware cursor is positioned
		// correctly for IME input while the answer editor is active.
		get focused(): boolean { return dialogFocused; },
		set focused(v: boolean) {
			dialogFocused = v;
			editor.focused = v && inputMode;
			tui.setShowHardwareCursor(v && inputMode);
		},
	};
}
