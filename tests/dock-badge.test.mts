import assert from "node:assert/strict";
import test from "node:test";

import { DOCK_ICON, dockBadge } from "../extensions/shared/dock-badge.ts";

const theme = { fg: (color: string, text: string) => `[${color}]${text}[/]` };
const expected = (color: string, dot: string, icon: string, label: string) =>
	`[${color}]${dot}[/] [accent]${icon}[/] [muted]${label}:[/]`;

test("dock badge uses one grammar for every state", () => {
	assert.equal(dockBadge(theme, DOCK_ICON.goal, "goal", "on"), expected("success", "●", DOCK_ICON.goal, "goal"));
	assert.equal(dockBadge(theme, DOCK_ICON.goal, "goal"), expected("success", "●", DOCK_ICON.goal, "goal"));
	assert.equal(dockBadge(theme, DOCK_ICON.invar, "invar", "off"), expected("dim", "○", DOCK_ICON.invar, "invar"));
	assert.equal(dockBadge(theme, DOCK_ICON.invar, "invar", "busy"), expected("warning", "●", DOCK_ICON.invar, "invar"));
	assert.equal(dockBadge(theme, DOCK_ICON.invar, "invar", "error"), expected("error", "●", DOCK_ICON.invar, "invar"));
	assert.equal(dockBadge(theme, DOCK_ICON.advisor, "advisor", "on"), expected("success", "●", DOCK_ICON.advisor, "advisor"));
});
