import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DOCK_ICON, dockBadge } from "../../shared/dock-badge.ts";
import { commandHint, type GoalCommands } from "../goal-controls.ts";
import { goalActivityEvents } from "../goal-ledger.ts";
import { otherOpenGoalCount } from "../goal-pool.ts";
import type { GoalRecord } from "../goal-record.ts";
import { loadGoalSettings } from "../goal-settings.ts";
import { goalStorageContext } from "../storage/goal-root.ts";
import type { AuditVerdict } from "../widgets/auditor-dashboard-model.ts";
import { GOAL_WIDGET_KEY, makeGoalWidgetFactory, type AuditorWidgetProgress, type GoalWidgetComponent } from "../widgets/goal-widget.ts";

export interface GoalUiDeps {
	getGoal(): GoalRecord | null;
	getPool(): Map<string, GoalRecord>;
	isInterruptionHeld(): boolean;
	goalForDisplay(): GoalRecord | null;
	getAuditProgress(): AuditorWidgetProgress | null;
	getDebugMode(): boolean;
	getStalled(): boolean;
	getExpanded(): boolean;
	getAuditResult(): { verdict: AuditVerdict; report: string; at: string } | null;
	getLoadedCommands(): GoalCommands | undefined;
	componentRef: { current: GoalWidgetComponent | null };
}

/**
 * Live above-editor widget for the active goal. Inspired by rpiv-todo's
 * TodoOverlay: register the widget once with a factory, read live state
 * via the closure at render time, and call `tui.requestRender()` on every
 * state change so the overlay refreshes without re-registration. Normal pi
 * renders still read current values through the closure; do not request
 * periodic renders just to tick elapsed time because terminal redraws pull
 * users out of scrollback while they review long goals and earlier context.
 *
 * Layout (sisyphus, running):
 *   <bolt> Sisyphus  [███░░] 3/5
 *   ├─ * extract validator … wire it … update tests.
 *   ├─ Status: sisyphus running · auto-continue · 14m 21s · 24.3k tokens
 *   └─ .pi/goals/active_goal_xxx.md
 *
 * Layout (paused with blocker):
 *   - Goal paused
 *   ├─ * improve benchmark coverage for the parser
 *   ├─ Status: paused (agent) · 2m 14s · 12.4k tokens
 *   ├─ Blocker: cannot find the tests directory
 *   └─ Suggested: ask the user for the test location
 */
export function createGoalUi(deps: GoalUiDeps) {
	const goalWidgetComponentRef = deps.componentRef;
	let widgetRegistered = false;
	let uiFlushScheduled = false;
	let lastUiCtx: ExtensionContext | null = null;

	function clearGoalWidget(ctx: ExtensionContext): void {
		lastUiCtx = null;
		widgetRegistered = false;
		goalWidgetComponentRef.current = null;
		if (ctx.hasUI) {
			ctx.ui.setStatus("goal", undefined);
			ctx.ui.setWidget(GOAL_WIDGET_KEY, undefined);
		}
	}

	/**
	 * P1-9: coalesced widget updates. Multiple updateUI calls within one
	 * synchronous block (a tool handler typically calls it 2–4 times) collapse
	 * into a single microtask render; the final turn_end render still shows the
	 * latest state. The render itself reads live state at flush time.
	 */
	function updateUI(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		lastUiCtx = ctx;
		if (uiFlushScheduled) return;
		uiFlushScheduled = true;
		queueMicrotask(() => {
			uiFlushScheduled = false;
			if (lastUiCtx) renderUI(lastUiCtx);
		});
	}

	function showGoalWidget(ctx: ExtensionContext, goalCwd: string, storage: ReturnType<typeof goalStorageContext>): void {
		if (!widgetRegistered) {
			ctx.ui.setWidget(
				GOAL_WIDGET_KEY,
				makeGoalWidgetFactory({
					getGoal: () => deps.goalForDisplay() ?? deps.getGoal(),
					getOpenGoalCount: () => otherOpenGoalCount(deps.getPool(), null),
					getAuditorProgress: () => deps.getAuditProgress(),
					getSettings: () => ({ ...loadGoalSettings(goalCwd), commands: deps.getLoadedCommands() }),
					getDebugMode: () => deps.getDebugMode(),
					getStalled: () => deps.getStalled(),
					getExpanded: () => deps.getExpanded(),
					getLedgerEvents: () => { const goal = deps.getGoal(); return goal ? goalActivityEvents(storage, goal.id) : []; },
					getAuditResult: () => deps.getAuditResult(),
					componentRef: goalWidgetComponentRef,
				}),
				{ placement: "aboveEditor" },
			);
			widgetRegistered = true;
		} else {
			goalWidgetComponentRef.current?.update();
		}
	}

	function renderUI(ctx: ExtensionContext): void {
		if (!deps.isInterruptionHeld()) ctx.ui.setStatus("goal-interrupt", undefined);
		const goalCwd = ctx.cwd;
		const storage = goalStorageContext(ctx);
		const totalOpen = otherOpenGoalCount(deps.getPool(), null);
		if (!deps.getGoal() && totalOpen === 0) {
			clearGoalWidget(ctx);
			return;
		}
		if (!deps.getGoal()) {
			// PR #29: layered hideUnfocusedBanner suppresses BOTH the unfocused
			// widget and the status hint. Focused dashboards and audit UI are
			// unaffected; the model-facing [PI GOAL UNFOCUSED] prompt is unchanged.
			if (loadGoalSettings(ctx.cwd).hideUnfocusedBanner === true) {
				clearGoalWidget(ctx);
				return;
			}
			ctx.ui.setStatus(
				"goal",
				`${dockBadge(ctx.ui.theme, DOCK_ICON.goal, "goal", "off")} ${ctx.ui.theme.fg("muted", `unfocused [${totalOpen} open] - ${commandHint("goal-focus", deps.getLoadedCommands())}`)}`,
			);
			showGoalWidget(ctx, goalCwd, storage);
			return;
		}

		// The goal widget is the single home for goal status: the status line
		// lives in the compact/expanded dashboard (goal: <label> [<usage>]
		// (+N open)), so the focused-goal footer segment is cleared — a stale
		// unfocused hint or earlier status must not linger once a goal is
		// focused. The unfocused branch above still sets its own hint.
		ctx.ui.setStatus("goal", undefined);
		showGoalWidget(ctx, goalCwd, storage);
	}

	return { updateUI, clearGoalWidget };
}
