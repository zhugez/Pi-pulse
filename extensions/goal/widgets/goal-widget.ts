import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import type { GoalSettings } from "../goal-settings.ts";
import type { GoalLedgerEvent } from "../goal-ledger.ts";
import type { AuditResultView, AuditorWidgetProgress, GoalWidgetRecord } from "./goal-widget/widget-render.ts";
import { GoalWidgetComponent } from "./goal-widget/widget-component.ts";

export { GoalWidgetComponent } from "./goal-widget/widget-component.ts";
export type { GoalWidgetOptions } from "./goal-widget/widget-component.ts";
export { WIDGET_HEIGHT_RESERVE, applyStableHeightBound, boundWidgetRenderLines } from "./goal-widget/height-bound.ts";
export { liveDisplayGoal, renderAuditResultCardView, renderAuditorWidgetLines, renderGoalWidgetLines } from "./goal-widget/widget-render.ts";
export type { AuditResultView, AuditorWidgetProgress, GoalWidgetRecord } from "./goal-widget/widget-render.ts";

export const GOAL_WIDGET_KEY = "goal";

/**
 * The above-editor widget registration factory (P1-12 extraction): builds the
 * GoalWidgetComponent factory the host UI calls at render time. Reads live
 * state through getters so renders always see the current goal.
 */
export function makeGoalWidgetFactory(opts: {
	getGoal: () => GoalWidgetRecord | null;
	getOpenGoalCount: () => number;
	getAuditorProgress: () => AuditorWidgetProgress | null;
	getSettings: () => GoalSettings;
	getDebugMode: () => boolean;
	getStalled: () => boolean;
	getExpanded?: () => boolean;
	getLedgerEvents?: () => GoalLedgerEvent[];
	getAuditResult?: () => AuditResultView | null;
	/** Receives the live widget so terminal shortcuts can scroll its viewports. */
	componentRef?: { current: GoalWidgetComponent | null };
}) {
	return (tui: TUI, theme: Theme) => {
		const component = new GoalWidgetComponent({
			tui,
			theme,
			getGoal: opts.getGoal,
			getOpenGoalCount: opts.getOpenGoalCount,
			getAuditorProgress: opts.getAuditorProgress,
			getSettings: opts.getSettings,
			getDebugMode: opts.getDebugMode,
			getStalled: opts.getStalled,
			getExpanded: opts.getExpanded,
			getLedgerEvents: opts.getLedgerEvents,
			getAuditResult: opts.getAuditResult,
		});
		if (opts.componentRef) opts.componentRef.current = component;
		return component;
	};
}
