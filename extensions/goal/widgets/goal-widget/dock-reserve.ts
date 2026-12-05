import type { TUI } from "@earendil-works/pi-tui";

type DockChild = { children?: DockChild[]; render?: (w: number) => string[] };

/**
 * Measure the rendered height of the dock chrome around the widget
 * (pending + status + editor + widgetBelow + footer) at the current width,
 * so the widget can size itself so its block plus the chrome never exceeds
 * the terminal (spec 2026-08-11): pi-tui full-renders (2J+3J, scrollback
 * wipe) whenever the first changed line is above its tracked viewport top
 * (`previousBufferLength − terminalRows`); when the widget's block pushes
 * the chat's append point and the status line above that, every agent
 * write wipes the terminal scrollback and the user is forced to the
 * bottom. Returns undefined (→ the static WIDGET_HEIGHT_RESERVE fallback)
 * when the TUI exposes no measurable dock (mock TUIs, headless).
 */
export function measureDockReserve(tui: TUI, widget: DockChild, width: number): number | undefined {
	const dockRoot = tui as unknown as { children?: DockChild[] };
	const top = dockRoot.children;
	if (!Array.isArray(top) || top.length < 2) return undefined;
	// Locate the dock list and the widget's own container:
	// regular mode — top-level [document, pending, status, widgetAbove,
	//   editor, widgetBelow, footer] with the widget directly inside
	//   widgetContainerAbove;
	// fullscreen mode — top-level [transcript, dock] with the widget
	//   inside widgetContainerAbove inside the dock VStack.
	let dockList: typeof top | undefined;
	let widgetContainer: (typeof top)[number] | undefined;
	for (const c of top) {
		const kids = Array.isArray(c.children) ? c.children : undefined;
		if (kids?.includes(widget)) {
			dockList = top;
			widgetContainer = c;
			break;
		}
		const nested = kids?.find((cc) => Array.isArray(cc.children) && cc.children!.includes(widget)) as (typeof top)[number] | undefined;
		if (nested) {
			dockList = kids!;
			widgetContainer = nested;
			break;
		}
	}
	if (!dockList || !widgetContainer) return undefined;
	let total = 0;
	for (let i = 0; i < dockList.length; i++) {
		const c = dockList[i]!;
		// Skip the document container / transcript (its height cancels out
		// of the viewport math: it sits above both the chat's append point
		// and the viewport top) and the widget's own container.
		if (dockList === top && i === 0) continue;
		if (c === widgetContainer) continue;
		if (typeof c?.render !== "function") continue;
		try {
			const lines = c.render(width);
			if (Array.isArray(lines)) total += lines.length;
		} catch {
			// A sibling render failure must never break the widget; fall
			// back to the static reserve.
			return undefined;
		}
	}
	// +1 slack so the strictest safety condition (chat append point below
	// the viewport top) holds even at the boundary.
	return total + 1;
}
