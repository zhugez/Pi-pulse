import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Editor, visibleWidth } from "@earendil-works/pi-tui";
import type { goalDialogControls } from "../goal-dialog-controls.ts";
import { BOX_PADDING, boxEdge, boxHints, boxRow, boxTitle, CHARM } from "../../shared/ui/index.ts";
import { SELECTED_MARK } from "../widgets/dialog-scaffold.ts";
import { truncateToWidth, wrapTextWithAnsi } from "../widgets/text-cache.ts";
import { findProposalPresentationSegments, fitDialogLines, fitOptionsInFrame } from "./dialog-fit.ts";
import type { GoalQuestionnaireAnswer, GoalQuestionnaireQuestion } from "./questionnaire-model.ts";

export type TaskPresentation = (marker: string) => { color: "success" | "muted" | "warning"; symbol: string };

export interface QuestionnaireDialogOption {
	label: string;
	isCustom?: boolean;
}

/** Layout state that persists across renders of one questionnaire dialog. */
export interface QuestionnaireDialogFrame {
	optionsStartIndex: number;
	questionBlockEnd: number;
	/** §options-scroll viewport state (select-mode + submit tabs only). */
	scrollTop: number;
	needsFollow: boolean;
	optionRanges: Array<[number, number]>;
}

export interface QuestionnaireRenderInput {
	theme: Theme;
	controls: ReturnType<typeof goalDialogControls>;
	editor: Editor;
	taskPresentation: TaskPresentation;
	questions: GoalQuestionnaireQuestion[];
	answers: Map<string, GoalQuestionnaireAnswer>;
	q: GoalQuestionnaireQuestion | undefined;
	opts: QuestionnaireDialogOption[];
	currentTab: number;
	optionIndex: number;
	inputMode: boolean;
	isMulti: boolean;
	auditorToggleInit?: { defaultEnabled: boolean };
	auditorEnabled: boolean;
	allAnswered: () => boolean;
	maxDialogLines: number | undefined;
	frame: QuestionnaireDialogFrame;
}

/** Render the questionnaire dialog lines for `width`, bounded to the terminal height. */
export function renderQuestionnaireDialog(input: QuestionnaireRenderInput, width: number): string[] {
	const { theme, controls, editor, taskPresentation, questions, answers, q, opts, currentTab, optionIndex, inputMode, isMulti, auditorToggleInit, auditorEnabled, allAnswered, maxDialogLines, frame } = input;
	const inner = Math.max(1, width - BOX_PADDING);
	// The first and last lines are the labels of the box borders, so the height
	// fitting below keeps both or replaces them with its scroll indicators.
	let lines: string[] = [];
	const add = (s: string) => lines.push(truncateToWidth(s, inner, "…"));
	const addWrapped = (s: string) => lines.push(...wrapTextWithAnsi(s, inner));
	/** Wraps section content, indenting every row below its section heading. */
	const addSectionContent = (styledLine: string) => {
		lines.push(...wrapTextWithAnsi(styledLine, Math.max(1, inner - 2)).map((row) => `  ${row}`));
	};
	let headingEnd = -1;
	const addSectionHeading = (name: string) => {
		const heading = `${boxTitle(CHARM.sparkle, name, theme)} `;
		add(heading + theme.fg("borderMuted", "─".repeat(Math.max(0, inner - visibleWidth(heading)))));
		headingEnd = lines.length;
	};
	const oneLine = (text: string) => text.replace(/\s+/g, " ");

	/** Render context lines with per-line styling. No truncation. */
	const renderContextLines = (context: string): void => {
		const rawLines = context.split("\n");
		for (const rawLine of rawLines) {
			const trimmed = rawLine.trim();
			// Empty line — preserve as spacing, except right below a heading
			if (!trimmed) {
				if (lines.length !== headingEnd) lines.push("");
				continue;
			}

			// 1. Announcement header — " Goal draft/tweak ready for confirmation."
			if (/^ Goal (draft|tweak) ready for confirmation\.$/.test(trimmed)) {
				addWrapped(theme.fg("accent", rawLine));
				continue;
			}

			// 2. Section marker — "─── Name ───" or the top border "┌─ Name ───┐"
			const sectionMatch = trimmed.match(/^(?:───|┌─)\s+(.+?)\s+─+┐?$/);
			if (sectionMatch) {
				addSectionHeading(sectionMatch[1]!);
				continue;
			}
			// The dialog box already frames the section, so its bottom border is left out.
			if (/^└─+┘$/.test(trimmed)) continue;

			// 3. Lines with │ prefix come from buildDraftConfirmationText / buildTweakConfirmationText.
			if (trimmed.startsWith("│")) {
				// The box replaces the pipe; keep any indent beyond its three-space gutter.
				const content = trimmed.slice(1).replace(/^ {1,3}/, "");
				// 3a. Task marker under │ prefix — detect before key-value to avoid
				// "marker t1: ..." being misinterpreted as a key-value pair.
				const pipeTaskMatch = content.trimStart().match(/^(\[.\]|[])(\s+)(.+)$/);
				if (pipeTaskMatch) {
					const indent = content.slice(0, content.length - content.trimStart().length);
					const marker = taskPresentation(pipeTaskMatch[1]!);
					addSectionContent(indent + theme.fg(marker.color, marker.symbol) + pipeTaskMatch[2]! + theme.fg("muted", pipeTaskMatch[3]!));
					continue;
				}
				// 3b. Yes/no values (e.g. "│   Auto-continue: yes")
				const toggleMatch = content.match(/^(.*?: +)(yes|no)$/);
				if (toggleMatch) {
					addSectionContent(theme.fg("muted", toggleMatch[1]!) + theme.fg(toggleMatch[2] === "yes" ? "success" : "warning", toggleMatch[2]!));
					continue;
				}
				// 3c. Generic content under │ prefix (topic, goal text, etc.)
				addSectionContent(theme.fg("muted", content));
				continue;
			}

			// 4. Goal objective structure lines — detected before task checkboxes
			// because === Goal could overlap with ─── markers but we already checked those.
			const GOAL_SECTION_RE = /^(=== (Goal|Sisyphus Goal) ===|Objective:|Success criteria:|Boundaries:|Constraints:|Verification contract:|If blocked:)/;
			if (GOAL_SECTION_RE.test(trimmed)) {
				addWrapped(theme.fg("accent", rawLine));
				continue;
			}

			// 5. Actual box-drawing borders (┌ └ ├ └ ┐ ┤ ┘ ─) — NOT │ which is handled above
			if (/^[┌├└┐┤┘─]/.test(trimmed)) {
				addWrapped(theme.fg("dim", rawLine));
				continue;
			}

			// 6. Task marker item — a Nerd Font marker (or a legacy "[ ]"/"[x]"/"[~]" bracket) with optional indent
			const checkMatch = trimmed.match(/^(\[.\]|[])(\s+)(.+)$/);
			if (checkMatch) {
				const bracket = checkMatch[1]!;
				const sep = checkMatch[2]!;
				const rest = checkMatch[3]!;
				const indent = rawLine.slice(0, rawLine.length - trimmed.length);
				const marker = taskPresentation(bracket);
				addWrapped(indent + theme.fg(marker.color, marker.symbol) + sep + theme.fg("muted", rest));
				continue;
			}

			// 7. Default: any remaining content (fallback)
			addWrapped(theme.fg("muted", rawLine));
		}
	};

	const onSubmitTab = currentTab === questions.length;
	const progress = isMulti && !onSubmitTab ? theme.fg("dim", ` · ${currentTab + 1}/${questions.length}`) : "";
	lines.push((onSubmitTab ? boxTitle(CHARM.heart, "Ready to submit", theme) : boxTitle(CHARM.flower, "Goal question", theme)) + progress);
	// Lines up to the question line (top border, tabs, question incl.
	// wraps) are the protected head — the slice below must never hide them.
	let protectedCount = lines.length;
	if (isMulti) {
		const tabs: string[] = ["← "];
		for (let i = 0; i < questions.length; i++) {
			const isActive = i === currentTab;
			const isAnswered = answers.has(questions[i]!.id);
			const label = ` ${isAnswered ? "" : ""} ${questions[i]!.id} `;
			tabs.push(isActive ? theme.bg("selectedBg", theme.fg("text", label)) : theme.fg(isAnswered ? "success" : "muted", label));
			tabs.push(" ");
		}
		const submitText = "  Submit ";
		tabs.push(currentTab === questions.length ? theme.bg("selectedBg", theme.fg("text", submitText)) : theme.fg(allAnswered() ? "success" : "dim", submitText));
		tabs.push(" →");
		add(tabs.join(""));
		lines.push("");
		protectedCount = lines.length;
	}

	function renderOptions() {
		frame.optionsStartIndex = lines.length;
		for (let i = 0; i < opts.length; i++) {
			const start = lines.length;
			const opt = opts[i]!;
			const selected = i === optionIndex;
			const prefix = selected ? theme.fg("accent", `${SELECTED_MARK} `) : "  ";
			const recTag = !opt.isCustom && q?.recommended === i ? theme.fg("success", " ") : "";
			addWrapped(prefix + theme.fg(selected ? "accent" : "text", `${i + 1}. ${opt.label}`) + recTag);
			frame.optionRanges[i] = [start, lines.length - 1];
		}
	}

	if (inputMode && q) {
		addWrapped(theme.fg("text", q.question));
		protectedCount = lines.length;
		if (q.context) renderContextLines(q.context);
		lines.push("");
		if (q.options.length > 0) {
			renderOptions();
			lines.push("");
		}
		add(theme.fg("muted", "Your answer:"));
		for (const line of editor.render(inner)) add(line);
	} else if (onSubmitTab) {
		for (const question of questions) {
			const answer = answers.get(question.id);
			add(`${theme.fg("muted", `${question.id}: `)}${answer ? theme.fg("text", `${answer.wasCustom ? "(wrote) " : ""}${oneLine(answer.answer)}`) : theme.fg("warning", "(unanswered)")}`);
		}
		lines.push("");
		add(allAnswered() ? theme.fg("success", `Press ${controls.hint("confirm")} to submit`) : theme.fg("warning", `Unanswered: ${questions.filter((qq) => !answers.has(qq.id)).map((qq) => qq.id).join(", ")}`));
	} else if (q) {
		addWrapped(theme.fg("text", q.question));
		frame.questionBlockEnd = lines.length;
		protectedCount = lines.length;
		if (q.context) renderContextLines(q.context);
		// Auditor toggle line between context and options
		if (auditorToggleInit) {
			const circle = auditorEnabled ? "" : "";
			const label = auditorEnabled ? "Auditor enabled" : "Auditor disabled";
			const color = auditorEnabled ? "success" : "warning";
			add(theme.fg(color, `${circle} ${label}`) + theme.fg("dim", `  (press '${controls.hint("toggleAuditor")}' to toggle)`));
		}
		const existing = answers.get(q.id);
		if (existing) add(theme.fg("dim", `Current: ${existing.wasCustom ? "(wrote) " : ""}${oneLine(existing.answer)}`));
		lines.push("");
		if (opts.length > 0) renderOptions();
		else add(theme.fg("muted", `Press ${controls.hint("confirm")} to write your answer`));
	}

	const hints = inputMode
		? ["Enter submit", `${controls.editorCancelHint()} cancel`]
		: [
			`${controls.navigationHint()} select`,
			`${controls.hint("confirm")} confirm`,
			...(isMulti ? [`${controls.hint("next")}/${controls.hint("previous")} switch question`] : []),
			...(auditorToggleInit ? [`${controls.hint("toggleAuditor")} toggle auditor`] : []),
			`${controls.hint("cancel")} cancel`,
		];
	lines.push(theme.fg("dim", boxHints(hints, width)));
	// Churn guard: bound to the terminal height (see factory top) so the
	// opened frame never exceeds the screen. Never slice the question:
	// keep the protected head, then spend the rest of the budget on the
	// tail (options/footer/bottom border) — or, for plain select-mode
	// questions where the options start right after the head, keep the
	// top options so the recommended one stays visible. Proposal
	// confirmations additionally keep the tasks section in frame; the
	// objective-box middle is sacrificed there because the full objective
	// is always in the scrollable transcript presentation (renderCall).
	if (maxDialogLines !== undefined && lines.length > maxDialogLines) {
		const proposalSegments = !inputMode && !onSubmitTab && !!q && q.context
			? findProposalPresentationSegments(lines, frame.optionsStartIndex)
			: null;
		if (proposalSegments) {
			// Proposal confirmations keep their segment protection (tasks +
			// auditor + options within the bound; the objective-box middle
			// stays in the scrollback presentation).
			lines = fitDialogLines(lines, maxDialogLines, protectedCount, proposalSegments);
		} else if (!inputMode && !onSubmitTab && frame.questionBlockEnd >= 0) {
			// Plain select-mode question tab: all options in frame;
			// question/context yields first (it stays in the transcript).
			const fitted = fitOptionsInFrame(lines, maxDialogLines, frame.questionBlockEnd, frame.optionsStartIndex, frame.optionRanges[frame.optionRanges.length - 1]?.[1] ?? -1);
			if (fitted) {
				lines = fitted;
				frame.scrollTop = 0;
				frame.needsFollow = false;
			} else {
				// Pathological: options alone overflow the bound — scroll
				// viewport is the last resort (nothing ever hidden).
				const scrollState = { scrollTop: frame.scrollTop, needsFollow: frame.needsFollow, optionRanges: frame.optionRanges, followIndex: optionIndex };
				lines = fitDialogLines(lines, maxDialogLines, protectedCount, null, scrollState, (s) => theme.fg("dim", s), controls.pagingHint());
				frame.scrollTop = scrollState.scrollTop;
				frame.needsFollow = scrollState.needsFollow;
			}
		} else {
			// Input mode, submit tab: legacy tail-keep / viewport behavior.
			const scrollState = !inputMode ? { scrollTop: frame.scrollTop, needsFollow: frame.needsFollow, optionRanges: frame.optionRanges, followIndex: optionIndex } : null;
			lines = fitDialogLines(lines, maxDialogLines, protectedCount, null, scrollState, (s) => theme.fg("dim", s), controls.pagingHint());
			if (scrollState) {
				frame.scrollTop = scrollState.scrollTop;
				frame.needsFollow = scrollState.needsFollow;
			}
		}
	}
	return [
		boxEdge(["╭", "╮"], lines[0]!, width, theme, "borderAccent"),
		...lines.slice(1, -1).map((line) => boxRow(line, width, theme, "borderAccent")),
		boxEdge(["╰", "╯"], lines.at(-1)!, width, theme, "borderAccent"),
	];
}
