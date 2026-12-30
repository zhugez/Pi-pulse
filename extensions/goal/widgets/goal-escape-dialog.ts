import { goalDialogControls } from "../goal-dialog-controls.ts";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { boxHints, boxTitle, CHARM, renderBox } from "../../shared/ui/index.ts";
import { choiceRows, DIALOG_MAX_WIDTH } from "./dialog-scaffold.ts";

/**
 * Result of the Escape dialog during audit.
 */
export type EscapeDialogResult = "complete_without_audit" | "continue_working";

/**
 * Show a TUI confirmation dialog when the user presses Escape during a completion audit.
 *
 * Presents two choices:
 *   - Mark complete without audit (skips auditor, marks goal complete immediately)
 *   - Continue working (returns to agent, goal stays active)
 *
 * Returns the user's choice. Escape or Enter on a focused option submits the selection.
 */
export async function showEscapeDialog(
	ctx: ExtensionContext,
	goalObjective: string,
): Promise<EscapeDialogResult> {
	if (!ctx.hasUI) {
		// Fallback for headless/RPC mode — return "continue" as the safe default
		return "continue_working";
	}

	const controls = goalDialogControls(typeof ctx.cwd === "string" ? ctx.cwd : process.cwd());
	return await ctx.ui.custom<EscapeDialogResult>(
		(tui: TUI, theme: Theme, _keybindings: unknown, done: (result: EscapeDialogResult) => void): Component => {
			const wasHardwareCursorShown = tui.getShowHardwareCursor();
			tui.setShowHardwareCursor(false);
			// Pause pi's working spinner for the dialog duration: its ~80ms re-renders
			// write output that snaps a scrolled-up user back to the terminal bottom.
			ctx.ui.setWorkingVisible(false);

			let selectedIndex = 1; // Default: "Continue working" (index 1)

			const OPTIONS: Array<{ label: string; value: EscapeDialogResult; description: string }> = [
				{
					label: "Mark complete without audit",
					value: "complete_without_audit",
					description: "Bypass the auditor and mark the goal complete now.",
				},
				{
					label: "Continue working",
					value: "continue_working",
					description: "Resume work on the goal. It stays active; the audit will not run this turn.",
				},
			];

			const dim = (s: string) => theme.fg("dim", s);

			// ── Component ────────────────────────────────────────────────────
			const component: Component & { dispose?(): void } = {
				dispose() {
					tui.setShowHardwareCursor(wasHardwareCursorShown);
					ctx.ui.setWorkingVisible(true);
				},

				invalidate(): void {
					// No cached state to invalidate
				},

				render(width: number): string[] {
					const boxWidth = Math.min(width, DIALOG_MAX_WIDTH);
					const title = boxTitle(CHARM.flower, "Audit interrupted", theme, "warning");
					const hints = [
						`${controls.navigationHint()} move`,
						`${controls.hint("confirm")} select`,
						`${controls.hint("cancel")} continue working`,
					];
					return renderBox(
						[
							{
								label: title + dim(" · continue = default"),
								rows: [dim(`Goal: ${goalObjective.replace(/\s+/g, " ").trim()}`)],
							},
							{
								label: boxTitle(CHARM.sparkle, "What next?", theme),
								rows: choiceRows(OPTIONS, selectedIndex, boxWidth, theme, "warning"),
							},
						],
						dim(boxHints(hints, boxWidth)),
						boxWidth,
						theme,
						"borderAccent",
					);
				},

				handleInput(data: string): void {
					if (controls.matches(data, "up")) {
						selectedIndex = (selectedIndex - 1 + OPTIONS.length) % OPTIONS.length;
						tui.requestRender();
						return;
					}
					if (controls.matches(data, "down")) {
						selectedIndex = (selectedIndex + 1) % OPTIONS.length;
						tui.requestRender();
						return;
					}
					if (controls.matches(data, "confirm")) {
						done(OPTIONS[selectedIndex]!.value);
						return;
					}
					if (controls.matches(data, "cancel")) {
						done("continue_working");
						return;
					}
				},
			};

			return component;
		},
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "70%",
				minWidth: 50,
				maxHeight: "50%",
			},
		},
	);
}
