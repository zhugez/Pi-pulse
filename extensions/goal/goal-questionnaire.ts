import { goalDialogControls } from "./goal-dialog-controls.ts";
import { TASK_MARK } from "./goal-format.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runQuestionnaireWithBasicDialogs } from "./goal-questionnaire/basic-dialogs.ts";
import { createRichQuestionnaireDialog } from "./goal-questionnaire/rich-dialog.ts";
import { normalizeQuestionnaireQuestions, proposalDecisionFromQuestionnaireResult, type GoalDraftingFocus, type GoalQuestionnaireQuestion, type GoalQuestionnaireResult, type ProposalDecision } from "./goal-questionnaire/questionnaire-model.ts";

export { computeDialogLineLimit, findProposalPresentationSegments, fitDialogLines } from "./goal-questionnaire/dialog-fit.ts";
export type { DialogScrollState, ProposalPresentationSegments } from "./goal-questionnaire/dialog-fit.ts";
export { DIALOG_UNAVAILABLE_HINT, formatQuestionnaireAnswers, isHeadlessQuestionSufficientForDraft, normalizeQuestionnaireQuestions, proposalDecisionFromQuestionnaireResult, proposalDialogFailureMessage, shouldAutoConfirmProposal } from "./goal-questionnaire/questionnaire-model.ts";
export type { GoalDraftingFocus, GoalQuestionnaireAnswer, GoalQuestionnaireQuestion, GoalQuestionnaireResult, ProposalDecision } from "./goal-questionnaire/questionnaire-model.ts";

/** Normalize legacy task brackets to the Nerd Font icon and semantic color.
 * Other bracketed context is preserved rather than interpreted as a task. */
function taskPresentation(marker: string): { color: "success" | "muted" | "warning"; symbol: string } {
	if (marker === TASK_MARK.complete || marker === "[x]") return { color: "success", symbol: TASK_MARK.complete };
	if (marker === TASK_MARK.skipped || marker === "[~]") return { color: "muted", symbol: TASK_MARK.skipped };
	return { color: "warning", symbol: marker === "[ ]" ? TASK_MARK.pending : marker };
}

/**
 * Shared question UI used by both the agent-callable goal_questionnaire tool and
 * the internal draft-confirm prompt. This keeps pi-goal self-contained and
 * avoids depending on external question/questionnaire packages.
 */
export async function runGoalQuestionnaire(ctx: ExtensionContext, rawQuestions: GoalQuestionnaireQuestion[], auditorToggleInit?: { defaultEnabled: boolean }): Promise<GoalQuestionnaireResult> {
	if (!ctx.hasUI) {
		return { questions: [], answers: [], cancelled: true };
	}

	const questions = normalizeQuestionnaireQuestions(rawQuestions);
	// `mode` is not a capability signal: pi-web runs in "rpc" mode and still renders
	// TUI components (headless TUI + line capture + key forwarding), so the rich
	// single-dialog questionnaire works there. The host itself decides — the factory
	// below bails out with done(undefined) when the TUI it passes lacks the required
	// surface, and that path already falls back to one dialog per question (rpc mode
	// additionally degrades on a thrown error — see the `showRichDialog()` call below).
	if (typeof ctx.ui.custom !== "function") {
		return runQuestionnaireWithBasicDialogs(ctx, questions, auditorToggleInit);
	}
	const controls = goalDialogControls(typeof ctx.cwd === "string" ? ctx.cwd : process.cwd());
	const showRichDialog = async () => await ctx.ui.custom<GoalQuestionnaireResult | undefined>((tui, theme, _kb, done) => {
		// Some web hosts invoke the factory with a render callback in place of a TUI.
		if (!tui || typeof tui.getShowHardwareCursor !== "function" || typeof tui.setShowHardwareCursor !== "function" || typeof tui.requestRender !== "function") {
			done(undefined);
			return { render: () => [], invalidate: () => {} };
		}
		return createRichQuestionnaireDialog({ ctx, tui, theme, done, questions, auditorToggleInit, controls, taskPresentation });
	});
	// RPC hosts historically never reached this path (the mode check sent them
	// straight to the per-question dialogs), so keep their safety net: a host that
	// advertises `custom` yet throws while building or rendering the component
	// degrades to per-question dialogs instead of failing the whole draft. Non-rpc
	// hosts keep upstream semantics — their errors surface to the caller.
	const result = ctx.mode === "rpc"
		? await showRichDialog().catch((error) => {
			// Degrading silently would look like the per-question dialogs came back for no
			// reason (and any already-answered questions are re-asked): say why first.
			ctx.ui.notify(
				`Goal dialog could not be rendered by this host (${error instanceof Error ? error.message : String(error)}); falling back to one dialog per question.`,
				"warning",
			);
			return undefined;
		})
		: await showRichDialog();
	if (result !== undefined) return result;
	return runQuestionnaireWithBasicDialogs(ctx, questions, auditorToggleInit);
}

/**
 * Confirm a proposed draft through the shared questionnaire UI. Escape / cancel
 * maps to "continue" so the user is never trapped.
 */
export async function showProposalDialog(
	ctx: ExtensionContext,
	confirmationText: string,
	focus: GoalDraftingFocus,
	defaultAuditorEnabled?: boolean,
): Promise<{ decision: ProposalDecision; auditorEnabled: boolean; unavailable: boolean }> {
	const headerTitle = focus === "sisyphus" ? "Confirm Sisyphus Goal Draft" : "Confirm Goal Draft";
	const result = await runGoalQuestionnaire(ctx, [{
		id: "confirm",
		question: headerTitle,
		context: confirmationText,
		options: ["Confirm — create this goal now", "Continue chatting — keep refining", "Cancel — discard this draft"],
		recommended: 0,
		allowCustom: false,
	}], defaultAuditorEnabled !== undefined ? { defaultEnabled: defaultAuditorEnabled } : undefined);
	const decision = proposalDecisionFromQuestionnaireResult({
		cancelled: result.cancelled,
		answer: result.answers[0]?.answer,
	});
	return { decision, auditorEnabled: result.auditorEnabled ?? true, unavailable: result.unavailable === true };
}
