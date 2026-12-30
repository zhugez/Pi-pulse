import { matchesKey } from "@earendil-works/pi-tui";
import { BOX_PADDING, boxHints, boxTitle, CHARM, renderBox } from "../../shared/ui/index.ts";
import { progressBar } from "./goal-dashboard-renderer/box-chrome.ts";
import { wrapTextWithAnsi } from "./text-cache.ts";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { displayObjectiveTitle, statusLabel } from "../goal-core.ts";
import { openGoalsFromPool } from "../goal-pool.ts";
import type { GoalRecord, GoalTask } from "../goal-record.ts";
import { countAllTasks, countTaskSubtree } from "../goal-task-count.ts";

// ── Structured line entries ──────────────────────────────────────────

type LineEntry =
	| { type: "separator" }
	| { type: "goal-header"; icon: string; title: string }
	| { type: "task-summary"; status: string; total: number; complete: number; skipped: number }
	| { type: "task"; goalId: string; taskId: string; status: GoalTask["status"]; branch: string; title: string }
	| { type: "empty-message"; text: string };

const MAX_BOX_WIDTH = 90;
const PAUSED_ICON = "\uf04c";

// ── Public API ───────────────────────────────────────────────────────

/**
 * Show a scrollable modal overlay displaying the current goal's task list.
 * Press 'a' to toggle between the current goal and all open goals.
 * Triggered by Ctrl+Shift+T. Dismisses on Escape.
 */
export async function showTaskListOverlay(
	ctx: ExtensionContext,
	goalsById: Map<string, GoalRecord>,
	focusedGoalId: string | null,
	opts: { onToggleTask?: (goalId: string, taskId: string) => Promise<{ ok: boolean; message?: string }> } = {},
): Promise<void> {
	if (!ctx.hasUI) return;

	await ctx.ui.custom<void>(
		(tui: TUI, theme: Theme, _keybindings: unknown, done: () => void): Component => {
			// ── Theme helpers ─────────────────────────────────────────────
			const dim = (s: string) => theme.fg("dim", s);

			// ── State ─────────────────────────────────────────────────────
			let showAllGoals = false;
			let entries: LineEntry[] = [];
			let totalOpenGoals = 0;
			let totalTaskCount = 0;
			// F3: interactive cursor over task rows; Enter toggles the task.
			let cursorEntryIndex = -1;
			let cursorMessage = "";

			function rebuildEntries(): void {
				entries = [];
				totalOpenGoals = 0;
				totalTaskCount = 0;

				const openGoals = openGoalsFromPool(goalsById);
				const targetGoals = showAllGoals
					? openGoals
					: openGoals.filter((g) => g.id === focusedGoalId);

				if (targetGoals.length === 0) {
					entries.push({ type: "empty-message", text: "No open goals to display." });
					return;
				}

				for (const [gIdx, goal] of targetGoals.entries()) {
					if (goal.taskList) {
						totalTaskCount += countAllTasks(goal.taskList.tasks);
					}

					if (gIdx > 0) {
						entries.push({ type: "separator" });
					}

					// Goal header
					const icon = goal.status === "paused" ? PAUSED_ICON
						: goal.sisyphus ? "" : "";
					const title = displayObjectiveTitle(goal.objective);
					const label = statusLabel(goal);
					entries.push({ type: "goal-header", icon, title });

					// Task summary & task list
					if (goal.taskList && goal.taskList.tasks.length > 0) {
						const { total, complete, skipped } = countTaskSubtree(goal.taskList.tasks);
						entries.push({ type: "task-summary", status: label, total, complete, skipped });

						const tasks = goal.taskList.tasks;
						for (let i = 0; i < tasks.length; i++) {
							const isLast = i === tasks.length - 1;
							collectTaskEntries(tasks[i]!, 1, isLast, entries, goal.id);
						}
					} else {
						entries.push({ type: "empty-message", text: `${label} · no tasks` });
					}

					totalOpenGoals++;
				}

				// F3: reset the cursor to the first task row after a rebuild.
				cursorEntryIndex = entries.findIndex((e) => e.type === "task");
				cursorMessage = "";
			}

			// Build initial entries
			rebuildEntries();

			// ── Render helpers ────────────────────────────────────────────

			/** Render a single line entry into styled wrapped rows */
			function renderEntry(entry: LineEntry, rowWidth: number, selected: boolean): string[] {
				switch (entry.type) {
					case "separator":
						return [""];

					case "goal-header": {
						const icon = theme.fg(entry.icon === PAUSED_ICON ? "muted" : "accent", entry.icon);
						return wrapTextWithAnsi(theme.bold(entry.title), Math.max(1, rowWidth - 2))
							.map((segment, i) => `${i === 0 ? icon : " "} ${segment}`);
					}

					case "task-summary": {
						const { status, complete, total, skipped } = entry;
						const bar = progressBar(theme, (complete / total) * 100, 10);
						return [`${bar} ${dim(`${complete}/${total} done${skipped > 0 ? ` (${skipped} skipped)` : ""} · ${status}`)}`];
					}

					case "task": {
						const [icon, color] = STATUS_ICONS[entry.status] ?? STATUS_ICONS.pending;
						const indent = entry.branch.length + 3;
						return wrapTextWithAnsi(entry.title, Math.max(1, rowWidth - indent)).map((segment, i) => {
							const title = selected ? theme.fg("accent", segment) : segment;
							return i === 0 ? `${dim(entry.branch)} ${theme.fg(color, icon)} ${title}` : " ".repeat(indent) + title;
						});
					}

					case "empty-message":
						return [dim(entry.text)];
				}
			}

			// ── Scroll state ──────────────────────────────────────────────
			let scrollOffset = 0;
			let lastRenderWidth = 80;

			// The "logical line count" is the number of entries (before wrapping).
			// We store rendered line count too since wrapped entries expand.
			let renderedLineCount = 0;

			function computeVisibleHeight(innerWidth: number): number {
				return Math.max(8, Math.floor(innerWidth / 2.8));
			}

			const wasHardwareCursorShown = tui.getShowHardwareCursor();
			tui.setShowHardwareCursor(false);

			// ── Component ─────────────────────────────────────────────────
			const component: Component & { dispose?(): void } = {
				dispose() {
					tui.setShowHardwareCursor(wasHardwareCursorShown);
				},

				invalidate(): void {},

				render(width: number): string[] {
					lastRenderWidth = width;

					const boxWidth = Math.min(width, MAX_BOX_WIDTH);
					const renderedLines = entries.flatMap((entry, i) =>
						renderEntry(entry, boxWidth - BOX_PADDING, opts.onToggleTask !== undefined && i === cursorEntryIndex));
					renderedLineCount = renderedLines.length;

					const visibleHeight = computeVisibleHeight(boxWidth - 2);
					const maxOffset = Math.max(0, renderedLineCount - visibleHeight);
					if (scrollOffset > maxOffset) scrollOffset = maxOffset;
					const end = Math.min(scrollOffset + visibleHeight, renderedLineCount);

					const rows = renderedLines.slice(scrollOffset, end);
					if (scrollOffset > 0) rows.unshift(dim(`\uf0d8 ${scrollOffset} more lines`));
					if (end < renderedLineCount) rows.push(dim(`\uf0d7 ${renderedLineCount - end} more lines`));
					if (cursorMessage) rows.push(theme.fg("warning", cursorMessage));

					const viewLabel = showAllGoals
						? `${totalOpenGoals} ${totalOpenGoals === 1 ? "goal" : "goals"}`
						: "current goal";
					const taskWord = totalTaskCount === 1 ? "task" : "tasks";
					const hints = [
						"↑↓/jk scroll",
						...(opts.onToggleTask ? ["enter toggle task"] : []),
						`a ${showAllGoals ? "show current" : "show all"}`,
						"esc close",
					];
					const label = boxTitle(CHARM.heart, "Tasks", theme) + dim(` · ${viewLabel} · ${totalTaskCount} ${taskWord}`);
					return renderBox([{ label, rows }], dim(boxHints(hints, boxWidth)), boxWidth, theme, "borderAccent");
				},

				handleInput(data: string): void {
					const visibleH = computeVisibleHeight(Math.min(lastRenderWidth, MAX_BOX_WIDTH) - 2);
					const maxO = Math.max(0, renderedLineCount - visibleH);

					if (matchesKey(data, "up") || matchesKey(data, "k")) {
						scrollOffset = Math.max(0, scrollOffset - 1);
						if (opts.onToggleTask) {
							let prev = -1;
							for (let i = cursorEntryIndex - 1; i >= 0; i--) {
								if (entries[i]?.type === "task") { prev = i; break; }
							}
							if (prev >= 0) cursorEntryIndex = prev;
						}
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "down") || matchesKey(data, "j")) {
						scrollOffset = Math.min(maxO, scrollOffset + 1);
						if (opts.onToggleTask) {
							for (let i = cursorEntryIndex + 1; i < entries.length; i++) {
								if (entries[i]?.type === "task") { cursorEntryIndex = i; break; }
							}
						}
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "pageUp")) {
						scrollOffset = Math.max(0, scrollOffset - visibleH);
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "pageDown")) {
						scrollOffset = Math.min(maxO, scrollOffset + visibleH);
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "home")) {
						scrollOffset = 0;
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "end")) {
						scrollOffset = maxO;
						tui.requestRender();
						return;
					}
					// Toggle view
					if (matchesKey(data, "a")) {
						showAllGoals = !showAllGoals;
						rebuildEntries();
						scrollOffset = 0;
						tui.requestRender();
						return;
					}
					if (matchesKey(data, "enter") && opts.onToggleTask) {
						const cursorEntry = entries[cursorEntryIndex];
						if (cursorEntry && cursorEntry.type === "task") {
							void (async () => {
								const result = await opts.onToggleTask!(cursorEntry.goalId, cursorEntry.taskId);
								if (result.ok) {
									rebuildEntries();
									tui.requestRender();
								} else {
									cursorMessage = result.message ?? "Toggle failed.";
									tui.requestRender();
									setTimeout(() => {
										cursorMessage = "";
										tui.requestRender();
									}, 2500);
								}
							})();
							return;
						}
						done();
						return;
					}
					if (matchesKey(data, "escape") || matchesKey(data, "enter")) {
						done();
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
				width: "80%",
				minWidth: 60,
				maxHeight: "80%",
			},
		},
	);
}

// ── Tree entry collection ─────────────────────────────────────────────

const STATUS_ICONS = { complete: ["\uf00c", "success"], skipped: ["\uf068", "muted"], pending: ["\uf10c", "mdHeading"] } as const;
const BRANCH = "├─";
const BRANCH_LAST = "└─";

function collectTaskEntries(
	task: GoalTask,
	depth: number,
	isLast: boolean,
	entries: LineEntry[],
	goalId: string,
): void {
	const branch = isLast ? BRANCH_LAST : BRANCH;

	entries.push({ type: "task", goalId, taskId: task.id, status: task.status, branch: "  ".repeat(depth - 1) + branch, title: task.title });

	if (task.subtasks && task.subtasks.length > 0) {
		for (let i = 0; i < task.subtasks.length; i++) {
			collectTaskEntries(task.subtasks[i]!, depth + 1, i === task.subtasks.length - 1, entries, goalId);
		}
	}
}
