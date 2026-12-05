import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { GoalRecord } from "../goal-record.ts";
import type { GoalSettings } from "../goal-settings.ts";
import type { GoalLedgerEvent } from "../goal-ledger.ts";
import {
	anchoredScrollOffset,
	clampScrollOffset,
	compactTaskViewportRows,
	deriveGoalDashboardModel,
	expandedTaskViewportRows,
	latestCompletedNodeIndex,
	maxScrollOffset,
	taskViewportPageSize,
	type GoalDashboardModel,
} from "./goal-dashboard-model.ts";
import { clampLinesToWidth } from "./goal-dashboard-renderer.ts";
import { WIDGET_HEIGHT_RESERVE, applyStableHeightBound } from "./goal-widget/height-bound.ts";
import { renderAuditResultCardView, renderGoalWidgetLines } from "./goal-widget/widget-render.ts";
import type { AuditResultView, AuditorWidgetProgress, GoalWidgetRecord } from "./goal-widget/widget-render.ts";
import { renderGoalDebugPanel } from "./goal-widget/debug-panel.ts";
import { measureDockReserve } from "./goal-widget/dock-reserve.ts";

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

export interface GoalWidgetOptions {
	theme: Theme;
	tui: TUI;
	getGoal: () => GoalWidgetRecord | null;
	getOpenGoalCount?: () => number;
	getAuditorProgress?: () => AuditorWidgetProgress | null;
	getSettings?: () => GoalSettings;
	getDebugMode?: () => boolean;
	/** F5: stalled badge (active auto-continue goal with no recent activity). */
	getStalled?: () => boolean;
	/** §10: dashboard expansion state (compact vs expanded task view). */
	getExpanded?: () => boolean;
	/** §12: durable ledger events for the recent-activity feed. */
	getLedgerEvents?: () => GoalLedgerEvent[];
	/** §15.4: finished audit result card (cleared after a short display). */
	getAuditResult?: () => AuditResultView | null;
}

export class GoalWidgetComponent implements Component {
	private theme: Theme;
	private tui: TUI;
	private getGoal: () => GoalWidgetRecord | null;
	private getOpenGoalCount: () => number;
	private getAuditorProgress: () => AuditorWidgetProgress | null;
	private getSettings: () => GoalSettings;
	private getDebugMode: () => boolean;
	private getStalled: () => boolean;
	private getExpanded: () => boolean;
	private getLedgerEvents: () => GoalLedgerEvent[];
	private getAuditResult: () => AuditResultView | null;

	// §9.6 scroll state: viewport offsets for the compact top-level list and
	// the expanded tree, compact scroll-focus engagement, and the re-anchor
	// bookkeeping (a new completion re-anchors to the latest completed task).
	private compactScrollOffset = 0;
	private expandedScrollOffset = 0;
	private lastRenderWidth = 100;
	private lastSeenGoalId: string | undefined;
	private lastSeenLatestCompletedAt: string | undefined;

	// Stable-height latch (spec 2026-08-11-stable-widget-height): the first
	// render of each regime commits the rendered height (natural when it fits,
	// else the cap); the height stays constant (head-slice growth, pad shrink)
	// until the regime, the terminal size, or the measured dock chrome changes,
	// so the buffer line count never changes and the terminal stops jumping to
	// the bottom.
	private stableHeightState: { stickyCap: number | undefined; stickyRegime: string | undefined; stickyTerminalRows: number | undefined; stickyReserve?: number } = {
		stickyCap: undefined,
		stickyRegime: undefined,
		stickyTerminalRows: undefined,
		stickyReserve: undefined,
	};

	constructor(options: GoalWidgetOptions) {
		this.theme = options.theme;
		this.tui = options.tui;
		this.getGoal = options.getGoal;
		this.getOpenGoalCount = options.getOpenGoalCount ?? (() => (this.getGoal() ? 1 : 0));
		this.getAuditorProgress = options.getAuditorProgress ?? (() => null);
		this.getSettings = options.getSettings ?? (() => ({}));
		this.getDebugMode = options.getDebugMode ?? (() => false);
		this.getStalled = options.getStalled ?? (() => false);
		this.getExpanded = options.getExpanded ?? (() => false);
		this.getLedgerEvents = options.getLedgerEvents ?? (() => []);
		this.getAuditResult = options.getAuditResult ?? (() => null);
	}

	/** Whether the dashboard is currently in expanded mode (§10). */
	isExpanded(): boolean {
		return this.getExpanded();
	}

	/** Pi 1.4's public focus getter and main-editor app wiring survive custom editors. */
	isMainEditorFocused(): boolean | undefined {
		const tui = this.tui as TUI & {getFocusedComponent?: () => Component | null};
		if (typeof tui.getFocusedComponent !== "function") return undefined;
		const focused = tui.getFocusedComponent() as (Component & {onSubmit?: unknown; actionHandlers?: unknown}) | null;
		// Pi copies these public app handlers when installing a replacement CustomEditor.
		// A foreign text editor can have getText/setText without owning app actions.
		return !!focused && typeof focused.onSubmit === "function"
			&& focused.actionHandlers instanceof Map && focused.actionHandlers.has("app.clear");
	}

	update(): void {
		this.tui.requestRender();
	}

	render(width: number): string[] {
		const settings = this.getSettings();
		this.lastRenderWidth = Math.max(1, width);
		// Terminal-height bound (spec 2026-08-10): read pi's terminal rows at
		// render time so the widget never fills the terminal — the chat/editor
		// stay visible and scrollable and the widget can never trigger pi-tui's
		// shrink full-render (\x1b[2J\x1b[H\x1b[3J) scrollback wipe. Same cast
		// pattern as the questionnaire churn guard; mock TUIs without a
		// `terminal` render unbounded.
		const terminalRows = (this.tui as unknown as { terminal?: { rows?: number } }).terminal?.rows;
		// Render the current branch unbounded (natural), then apply the
		// stable-height bound (spec 2026-08-11): the rendered height latches at
		// the first render of each regime and stays constant (fits and capped),
		// so the dock height / buffer line count stop changing and the
		// terminal stops jumping to the bottom.
		const natural = this.renderNatural(width);
		const regime = this.stableHeightRegime();
		// Reserve adapted to the actual dock chrome (status + editor + footer +
		// pending): the widget's block plus the chrome must never exceed the
		// terminal, or the chat's appended lines and the status line land above
		// pi-tui's viewport top and every agent write wipes the scrollback.
		const reserve = measureDockReserve(this.tui, this, width) ?? WIDGET_HEIGHT_RESERVE;
		return applyStableHeightBound(natural, terminalRows, this.stableHeightState, regime, reserve);
	}

	/** Focused dashboard model for the current goal (null without a goal). */
	private deriveFocusedModel(settings: GoalSettings): GoalDashboardModel | null {
		const goal = this.getGoal();
		const otherCount = Math.max(0, this.getOpenGoalCount() - 1);
		return goal ? deriveGoalDashboardModel(goal as GoalRecord | null, {
			focused: true,
			otherOpenGoals: otherCount,
			ledgerEvents: this.getLedgerEvents(),
			tasksDisabled: settings.disableTasks === true,
			maxAutonomousRuns: settings.maxAutonomousRuns,
			idleContinuationBackoff: settings.idleContinuationBackoff,
			commands: settings.commands,
		}) : null;
	}

	/** The current widget branch rendered unbounded (no terminal-height bound). */
	private renderNatural(width: number): string[] {
		const settings = this.getSettings();
		const safeWidth = Math.max(1, width);
		// §15.4: a finished audit shows its result card until cleared.
		const auditResult = this.getAuditResult();
		if (auditResult) {
			return clampLinesToWidth(renderAuditResultCardView(auditResult, this.theme, width), width);
		}
		const model = this.deriveFocusedModel(settings);
		this.maybeReanchor(model);
		const lines = renderGoalWidgetLines(this.getGoal(), this.theme, safeWidth, {
			openGoalCount: this.getOpenGoalCount(),
			auditorProgress: this.getAuditorProgress(),
			disableTasks: settings.disableTasks,
			stalled: this.getStalled(),
			expanded: this.getExpanded(),
			ledgerEvents: this.getLedgerEvents(),
			debug: this.getDebugMode(),
			model,
			compactScrollOffset: this.compactScrollOffset,
			expandedScrollOffset: this.expandedScrollOffset,
			expandedTaskRows: expandedTaskViewportRows(this.lastRenderWidth),
			keybindings: settings.keybindings?.dashboard,
			auditorKey: settings.keybindings?.toggleAuditor,
			commands: settings.commands,
			interruptAuditKey: settings.keybindings?.interruptAudit,
		});
		if (this.getDebugMode()) {
			lines.push(...renderGoalDebugPanel(this.theme, this.getGoal(), width));
		}
		return clampLinesToWidth(lines, width);
	}

	/**
	 * Stable-height regime key: the latch belongs to one goal, goal status,
	 * widget state kind (focused / audit / result / unfocused / none),
	 * expansion mode, debug mode, task setting, and task presence — a change
	 * clears the latch so the new mode starts from its own natural height.
	 * Task presence re-latches a structurally empty goal (0 tasks → tiny
	 * dashboard) when its first task appears — a rare structural jump, not
	 * steady-state churn.
	 */
	private stableHeightRegime(): string {
		const settings = this.getSettings();
		const goal = this.getGoal();
		let stateKind: string;
		if (this.getAuditResult()) stateKind = "result";
		else if (this.getAuditorProgress()) stateKind = "audit";
		else if (goal) stateKind = "focused";
		else stateKind = this.getOpenGoalCount() > 0 ? "unfocused" : "none";
		const hasTasks = (goal?.taskList?.tasks?.length ?? 0) > 0;
		return [goal?.id ?? "∅", goal?.status ?? "∅", stateKind, String(this.getExpanded()), String(this.getDebugMode()), String(settings.disableTasks === true), String(hasTasks)].join("|");
	}

	/**
	 * §9.6 re-anchor rule: when the goal changes or a new task completes (the
	 * latest completedAt moves), reset both viewports to the anchored defaults
	 * so the most recently completed work stays visible. Between such events
	 * the user's manual scroll position is preserved.
	 */
	private maybeReanchor(model: GoalDashboardModel | null): void {
		const latestAt = latestCompletedNodeIndex(model?.taskTree ?? []) >= 0
			? model!.taskTree[latestCompletedNodeIndex(model!.taskTree)]!.completedAt
			: undefined;
		if (model?.goalId === this.lastSeenGoalId && latestAt === this.lastSeenLatestCompletedAt) return;
		this.lastSeenGoalId = model?.goalId;
		this.lastSeenLatestCompletedAt = latestAt;
		if (!model || model.taskTree.length === 0) {
			this.compactScrollOffset = 0;
			this.expandedScrollOffset = 0;
			return;
		}
		const topLevel = model.taskTree.filter((n) => n.depth === 0);
		this.compactScrollOffset = anchoredScrollOffset(topLevel, compactTaskViewportRows(this.lastRenderWidth));
		this.expandedScrollOffset = anchoredScrollOffset(model.taskTree, expandedTaskViewportRows(this.lastRenderWidth));
	}

	/**
	 * Scroll the compact task list with a Ctrl+Shift chord (§9.6). The chords
	 * are free in pi (the editor owns the plain arrows), so no focus state is
	 * needed — but they are consumed only when the compact list actually
	 * overflows its viewport, so they never swallow keystrokes for a short
	 * list. Returns true when the key was consumed.
	 */
	handleCompactScrollKey(key: "up" | "down" | "pageUp" | "pageDown" | "home" | "end"): boolean {
		if (this.getExpanded()) return false;
		const model = this.deriveFocusedModel(this.getSettings());
		this.maybeReanchor(model);
		const list = model?.taskTree.filter((n) => n.depth === 0) ?? [];
		const rows = compactTaskViewportRows(this.lastRenderWidth);
		if (list.length <= rows) return false;
		let offset = clampScrollOffset(this.compactScrollOffset, list.length, rows);
		if (key === "up") offset -= 1;
		else if (key === "down") offset += 1;
		else if (key === "pageUp") offset -= taskViewportPageSize(rows);
		else if (key === "pageDown") offset += taskViewportPageSize(rows);
		else if (key === "home") offset = 0;
		else if (key === "end") offset = maxScrollOffset(list.length, rows);
		offset = clampScrollOffset(offset, list.length, rows);
		this.compactScrollOffset = offset;
		this.tui.requestRender();
		return true;
	}

	/**
	 * Handle a navigation key for the expanded dashboard. The expanded
	 * dashboard is modal — while it is open it owns the arrow keys (like the
	 * session tree or model selector), so plain ↑/↓/PgUp/PgDn scroll the task
	 * tree and Esc collapses. Returns true when the key was consumed.
	 * Clamps at both ends; Home/End jump to the edges; PgUp/PgDn page by one
	 * viewport.
	 */
	handleNavigationKey(key: "up" | "down" | "pageUp" | "pageDown" | "home" | "end"): boolean {
		if (!this.getExpanded()) return false;
		const model = this.deriveFocusedModel(this.getSettings());
		this.maybeReanchor(model);
		const list = model?.taskTree ?? [];
		if (list.length === 0) return false;
		const rows = expandedTaskViewportRows(this.lastRenderWidth);
		const maxO = maxScrollOffset(list.length, rows);
		if (maxO <= 0) return true;
		let offset = clampScrollOffset(this.expandedScrollOffset, list.length, rows);
		if (key === "up") offset -= 1;
		else if (key === "down") offset += 1;
		else if (key === "pageUp") offset -= taskViewportPageSize(rows);
		else if (key === "pageDown") offset += taskViewportPageSize(rows);
		else if (key === "home") offset = 0;
		else if (key === "end") offset = maxO;
		offset = clampScrollOffset(offset, list.length, rows);
		this.expandedScrollOffset = offset;
		this.tui.requestRender();
		return true;
	}

	invalidate(): void {
		this.tui.requestRender();
	}
}
