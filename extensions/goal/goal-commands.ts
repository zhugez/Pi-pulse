import { GOAL_COMMANDS, commandPaths, commandProblems, commandRoutes, matchCommandRoute, type GoalCommandId } from "./goal-controls.ts";
import { showGoalControls } from "./widgets/goal-controls-dialog.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadGoalSettings } from "./goal-settings.ts";
import { buildGoalListText } from "./goal-pool.ts";
import { clearGoalDrafting, hasActiveDraft, startGoalDrafting } from "./goal-drafting.ts";
import type { GoalCore } from "./goal-state.ts";
import { focusGoalCommand, handleDirectGoalSet, handleGoalClear, handleGoalPause, handleGoalResume, runGoalTweak, unfocusGoalCommand } from "./goal-commands/goal-actions.ts";
import { runGoalRecovery, runGoalRefresh, showGoalStatus } from "./goal-commands/goal-reports.ts";
import { handleSettingsMenu } from "./goal-commands/settings-menu.ts";

export { diffGoalRefreshState } from "./goal-commands/goal-reports.ts";
export type { GoalRefreshState } from "./goal-commands/goal-reports.ts";

/**
 * Stable command actions retain their lifecycle checks. Configured invocation
 * paths are registered at load time; aliases and subcommands share the same
 * handler and argument completion. /goal-settings remains the recovery entry.
 */
export function registerGoalCommands(core: GoalCore): void {
	const { pi } = core;
	type Definition = { description: string; handler: (args: string, ctx: ExtensionContext) => Promise<void> };
	const actions = new Map<GoalCommandId, Definition>();
	const define = (id: GoalCommandId, definition: Definition): void => { actions.set(id, definition); };

	// /goal and /sisyphus are the guided default. -direct commands are the explicit bypass.
	define("goal", {
		description: "Draft a regular goal with clarification, task planning, and confirmation.",
		handler: async (rawArgs, ctx) => {
			await startGoalDrafting(core, ctx, "goal", rawArgs);
		},
	});
	define("sisyphus", {
		description: "Draft a Sisyphus goal with clarification, task planning, and confirmation.",
		handler: async (rawArgs, ctx) => {
			await startGoalDrafting(core, ctx, "sisyphus", rawArgs);
		},
	});
	define("goal-cancel", {
		description: "Cancel the in-progress guided draft without creating or modifying a goal.",
		handler: async (_rawArgs, ctx) => {
			if (!hasActiveDraft(core)) {
				ctx.ui.notify("No active draft to cancel.", "info");
				return;
			}
			clearGoalDrafting(core, ctx);
			core.clearContinuationState();
			ctx.ui.notify("Draft cancelled; no goal was created. The execution profile is restored.", "info");
		},
	});
	define("goal-direct", {
		description: "Create and start a regular goal immediately, without drafting.",
		handler: async (rawArgs, ctx) => { handleDirectGoalSet(core, rawArgs, ctx, "goal"); },
	});
	define("sisyphus-direct", {
		description: "Create and start a Sisyphus goal immediately, without drafting.",
		handler: async (rawArgs, ctx) => { handleDirectGoalSet(core, rawArgs, ctx, "sisyphus"); },
	});
	define("goal-list", {
		description: "List all open goals and the current focus.",
		handler: async (_rawArgs, ctx) => {
			core.reconcileFocusedGoalFromDisk(ctx);
			ctx.ui.notify(buildGoalListText(core.goalsById, core.focusedGoalId), "info");
			core.updateUI(ctx);
		},
	});
	define("goal-status", {
		description: "Show the unified goal dashboard (read-only). Append \"verbose\" for full detail or \"health\" for storage/runtime checks.",
		handler: async (rawArgs, ctx) => {
			await showGoalStatus(core, rawArgs ?? "", ctx);
		},
	});
	define("goal-refresh", {
		description: "Re-read goal storage caches (pool, ledger, settings) from disk and report what changed. Picks up external edits to .pi files — no file watchers needed.",
		handler: async (_rawArgs, ctx) => {
			await runGoalRefresh(core, ctx);
		},
	});
	define("goal-recovery", {
		description: "Read-only storage/recovery report (malformed goal files, malformed ledger lines, stale locks, orphaned snapshot data). Append \"repair\" to remove stale locks and refresh the pool snapshot after confirmation (with backup).",
		handler: async (rawArgs, ctx) => {
			await runGoalRecovery(core, (rawArgs ?? "").trim(), ctx);
		},
	});
	define("goal-focus", {
		description: "Choose which open goal this session focuses on.",
		handler: async (_rawArgs, ctx) => {
			await focusGoalCommand(core, ctx);
		},
	});
	define("goal-unfocus", {
		description: "Stop focusing the current goal (session only; goal stays open).",
		handler: async (_rawArgs, ctx) => {
			unfocusGoalCommand(core, ctx);
		},
	});
	define("goal-settings", {
		description: "Goal settings and controls; accepts controls for commands, keys and pause order.",
		handler: async (rawArgs, ctx) => {
			if (rawArgs.trim() === "controls") await showGoalControls(core, ctx);
			else await handleSettingsMenu(core, ctx);
		},
	});
	define("goal-tweak", {
		description: "Revise the current goal or its token budget with confirmation.",
		handler: async (rawArgs, ctx) => {
			await runGoalTweak(core, rawArgs, ctx);
		},
	});
	define("goal-clear", {
		description: "Archive the current goal after confirmation (user-owned abandonment).",
		handler: async (_rawArgs, ctx) => {
			await handleGoalClear(core, ctx);
		},
	});
	define("goal-pause", {
		description: "Pause the currently running goal and stop its turn.",
		handler: async (_rawArgs, ctx) => {
			await handleGoalPause(core, ctx);
		},
	});
	define("goal-resume", {
		description: "Continue now and renew the configured autonomous-run allowance.",
		handler: async (_rawArgs, ctx) => {
			await handleGoalResume(core, ctx);
		},
	});
	const configured = loadGoalSettings(process.cwd()).commands;
	const problems = commandProblems(configured);
	core.loadedCommands = problems.length ? undefined : configured;
	core.controlWarnings = problems;
	const routes = commandRoutes(core.loadedCommands);
	core.invokeGoalCommand = async (id, args, ctx) => {
		const action = actions.get(id);
		if (!action) return;
		core.enterGoalModal();
		try { await action.handler(args, ctx); }
		finally { core.exitGoalModal(); }
	};
	const roots = [...actions.keys()].flatMap(id => commandPaths(core.loadedCommands, id).map(route => route.split(" ")[0]!));
	for (const root of new Set([...roots, "goal-settings"])) {
		const rootRoutes = routes.filter(route => route.path.split(" ")[0] === root);
		const direct = rootRoutes.find(route => route.path === root);
		pi.registerCommand(root, {
			description: direct ? actions.get(direct.id)!.description : `Goal actions: ${rootRoutes.map(route => route.path.slice(root.length + 1)).join(", ")}`,
			getArgumentCompletions: prefix => rootRoutes.filter(route => route.path !== root && route.path.slice(root.length + 1).startsWith(prefix)).map(route => ({ value: route.path.slice(root.length + 1), label: route.path.slice(root.length + 1), description: GOAL_COMMANDS.find(([id]) => id === route.id)![1] })),
			handler: async (args, ctx) => {
				const match = matchCommandRoute(routes, root, args);
				if (match) await core.invokeGoalCommand!(match.id, match.args, ctx);
				else ctx.ui.notify(`Choose a goal command: ${rootRoutes.map(route => `/${route.path}`).join(", ")}`, "info");
			},
		});
	}

}
