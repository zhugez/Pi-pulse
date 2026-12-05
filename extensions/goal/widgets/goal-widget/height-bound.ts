// ── terminal-height bound (spec 2026-08-10-widget-height-bound-scrollback-fix) ──

/**
 * Minimum rows reserved below/around the widget so pi's frame stays usable
 * when the widget is at its cap: status line (1) + editor minimum (3) +
 * footer (1) + a chat row (1). With the widget capped at
 * `terminalRows − WIDGET_HEIGHT_RESERVE`, the widget never fills the terminal:
 * the chat row stays in the frame, the widget's top lines stay within the
 * viewport (no pi-tui full-render scrollback wipe), and the editor/footer
 * stay visible — the equal-height scroll-up failure is impossible. Kept at
 * the minimum that still guarantees the chat row: a larger reserve would
 * slice dashboards that genuinely fit (e.g. the expanded 24-line dashboard
 * on a 30-row terminal renders unchanged at 24 + 5 chrome + 1 chat = 30).
 */
export const WIDGET_HEIGHT_RESERVE = 6;

/**
 * Deterministic height guard: cap rendered lines to the terminal height minus
 * the reserved chrome. Head slice, because the dashboard's content priority
 * is top-down (identity → status → progress → tasks → details → hints); the
 * goal identity/status and the interactive task list stay in frame. Pure
 * index function — stable across renders, so the widget never shrinks on its
 * own and can never trigger pi-tui's clearOnShrink full-render
 * (`\x1b[2J\x1b[H\x1b[3J` scrollback wipe). No-op (unbounded) when
 * terminalRows is missing (mock TUI, headless contexts, /goal-status text).
 *
 * This pure head-slice is the terminal bound for direct callers. The live
 * component additionally applies the stable-height bound
 * (spec 2026-08-11-stable-widget-height) so the rendered height stays
 * constant within each regime — see applyStableHeightBound.
 */
export function boundWidgetRenderLines(lines: string[], terminalRows: number | undefined): string[] {
	if (!terminalRows || terminalRows <= 0) return lines;
	const cap = Math.max(1, terminalRows - WIDGET_HEIGHT_RESERVE);
	if (lines.length <= cap) return lines;
	return lines.slice(0, cap);
}

/**
 * Stable rendered height per regime (spec 2026-08-11-stable-widget-height).
 *
 * The widget's natural (unbounded) height varies with goal state — activity
 * feed growth, current-task contract/evidence wrapping, verification text,
 * budget, task growth (measured 4..31 lines on a 24-row terminal). Every
 * natural-height change alters the dock height → the terminal buffer's line
 * count changes → the terminal scrolls to the bottom and the user cannot hold
 * a scroll position to read the chat. The latch makes the rendered height
 * invariant to goal-state changes in EVERY case (fits and capped):
 *
 * - the first render of each regime commits the rendered height
 *   (min(natural, cap)) and every later render of that regime renders exactly
 *   that many lines — growth is head-sliced, shrink is blank-padded, the
 *   height never changes;
 * - resizing the terminal clears the latch and re-evaluates
 *   min(natural, newCap): growing the terminal reveals more of the widget,
 *   shrinking re-caps;
 * - a regime change (goal id/status, widget state kind, compact↔expanded,
 *   debug mode, tasks disabled, first task appearing) clears the latch so the
 *   new mode starts from its own natural height.
 *
 * Pure given the persisted latch state: deterministic, no timers, no
 * randomness — the same goal state on the same terminal renders the same
 * lines on every render.
 */
export function applyStableHeightBound(
	lines: string[],
	terminalRows: number | undefined,
	state: { stickyCap: number | undefined; stickyRegime: string | undefined; stickyTerminalRows: number | undefined; stickyReserve?: number },
	regime: string,
	reserve: number = WIDGET_HEIGHT_RESERVE,
): string[] {
	if (!terminalRows || terminalRows <= 0) return lines;
	const cap = Math.max(1, terminalRows - reserve);
	if (state.stickyTerminalRows !== terminalRows) {
		// Terminal resized: adapt to the new height (grow/shrink to fit).
		state.stickyCap = undefined;
		state.stickyTerminalRows = terminalRows;
	}
	if (state.stickyReserve !== reserve) {
		// The chrome below the widget changed (editor grew/shrunk, status,
		// footer, pending): re-evaluate so the widget's block plus the chrome
		// never exceeds the terminal — otherwise the chat's appended lines
		// and the status line land above pi-tui's viewport top and every
		// agent write triggers a 2J+3J scrollback wipe (spec 2026-08-11).
		state.stickyCap = undefined;
		state.stickyReserve = reserve;
	}
	if (state.stickyRegime !== regime) {
		// Mode/state changed: the latch belongs to one regime.
		state.stickyCap = undefined;
		state.stickyRegime = regime;
	}
	if (state.stickyCap === undefined) {
		// First render of the regime: latch the height — the natural height
		// when it fits, else the cap. Constant from here on, fits AND capped.
		state.stickyCap = Math.min(lines.length, cap);
	}
	if (lines.length > state.stickyCap) {
		// Growth past the committed height: head-slice (the dashboard's
		// content priority is top-down), so the buffer line count never
		// changes.
		return lines.slice(0, state.stickyCap);
	}
	if (lines.length < state.stickyCap) {
		// Natural dipped below the committed height: pad deterministically so
		// the buffer line count never changes. Blank rows after the box footer
		// — honest filler (the …/↑ N more markers are only for hidden content).
		const padded = lines.slice();
		while (padded.length < state.stickyCap) padded.push("");
		return padded;
	}
	// Exactly the committed height: unchanged.
	return lines;
}
