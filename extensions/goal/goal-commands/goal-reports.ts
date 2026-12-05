import { goalStoragePath, goalStorageRoot } from "../storage/goal-root.ts";
import { existsSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadGoalSettings } from "../goal-settings.ts";
import { otherOpenGoalCount } from "../goal-pool.ts";
import { invalidateGoalLedgerCache, readGoalLedger } from "../goal-ledger.ts";
import { buildGoalStatusText } from "../goal-status.ts";
import { effectiveSettingsReport, invalidateGoalSettingsCache, loadGoalSettingsFileConfig } from "../goal-settings.ts";
import { invalidateGoalPoolCache, readActiveGoalPool } from "../storage/goal-files.ts";
import { formatRecoveryReport, runRecoveryReport, runRecoveryRepair } from "../goal-recovery.ts";
import { formatCheckpointHealthReport, readSessionCheckpointHealth } from "../goal-session-health.ts";
import type { GoalCore } from "../goal-state.ts";

export interface GoalRefreshState {
	poolIds: Iterable<string>;
	ledgerEvents: number;
	ledgerMalformed: number;
	/** Stable fingerprint of the effective settings (JSON of the parsed file). */
	settings: string;
}

/**
 * Pure diff of a goal-refresh cycle (before invalidation vs after re-read).
 * Unit-testable without the command harness; the command renders the changes.
 */
export function diffGoalRefreshState(before: GoalRefreshState, after: GoalRefreshState): string[] {
	const changes: string[] = [];
	const beforeIds = new Set(before.poolIds);
	const afterIds = new Set(after.poolIds);
	const added = [...afterIds].filter((id) => !beforeIds.has(id)).sort();
	const removed = [...beforeIds].filter((id) => !afterIds.has(id)).sort();
	if (added.length > 0) changes.push(`pool: ${added.length} goal(s) added — ${added.join(", ")}`);
	if (removed.length > 0) changes.push(`pool: ${removed.length} goal(s) removed — ${removed.join(", ")}`);
	if (after.ledgerEvents !== before.ledgerEvents) {
		changes.push(`ledger: ${before.ledgerEvents} -> ${after.ledgerEvents} events`);
	}
	if (after.ledgerMalformed !== before.ledgerMalformed) {
		changes.push(`ledger: malformed entries ${before.ledgerMalformed} -> ${after.ledgerMalformed}`);
	}
	if (before.settings !== after.settings) {
		changes.push("settings: effective settings changed (external edit)");
	}
	return changes;
}

export async function runGoalRecovery(core: GoalCore, rawArgs: string, ctx: ExtensionContext): Promise<void> {
	const report = runRecoveryReport(ctx);
	if (/^repair$/i.test(rawArgs)) {
		const result = await runRecoveryRepair(ctx, report, async () => {
			const confirmed = await ctx.ui.confirm(`Remove ${report.staleLocks.length} stale lock(s) and refresh the pool snapshot?`, `Files are backed up to .pi/goals/.recovery-backup first.`);
			return confirmed === true;
		});
		if (result.confirmed) {
			ctx.ui.notify(result.applied.length > 0
				? `goal-recovery repair: ${result.applied.length} operation(s) applied.\n${result.applied.map((a) => `  - ${a}`).join("\n")}\nBackup: ${result.backupDir}`
				: "goal-recovery repair: nothing to repair.", "info");
		} else {
			ctx.ui.notify("goal-recovery repair: cancelled — nothing changed.", "info");
		}
		return;
	}
	// Issue #30: surface persisted-checkpoint health for this session file
	// (read-only). Legacy full checkpoints are repairable offline with the
	// shipped pi-goal-x-recover CLI; this command never writes.
	const sessionFile = (ctx.sessionManager as { getSessionFile?: () => string | undefined } | undefined)?.getSessionFile?.();
	const checkpointHealth = sessionFile ? readSessionCheckpointHealth(sessionFile) : null;
	const checkpointSection = checkpointHealth && checkpointHealth.total > 0
		? `\n\n${formatCheckpointHealthReport(checkpointHealth, sessionFile)}`
		: "";
	ctx.ui.notify(
		formatRecoveryReport(report, core.loadedCommands) + checkpointSection,
		report.healthy && (checkpointHealth?.legacyFull ?? 0) === 0 ? "info" : "warning",
	);
}

export async function runGoalRefresh(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	// Pre-state snapshots are cache-served (0 fs ops); the re-reads after
	// invalidation go cold. This is the explicit user-owned path for picking
	// up external edits — no watchers, no per-turn polling.
	const beforePool = readActiveGoalPool(ctx);
	const beforeLedger = readGoalLedger(ctx);
	// Settings: the before fingerprint is cache-served; the after one is a
	// cold re-read after invalidation — so an external settings edit shows
	// up as a fingerprint difference.
	const beforeSettings = settingsFingerprint(ctx);

	invalidateGoalPoolCache();
	invalidateGoalLedgerCache();
	invalidateGoalSettingsCache();

	const afterPool = readActiveGoalPool(ctx);
	const afterLedger = readGoalLedger(ctx);
	const afterSettings = settingsFingerprint(ctx);

	const changes = diffGoalRefreshState({
		poolIds: beforePool.keys(),
		ledgerEvents: beforeLedger.events.length,
		ledgerMalformed: beforeLedger.malformed,
		settings: beforeSettings,
	}, {
		poolIds: afterPool.keys(),
		ledgerEvents: afterLedger.events.length,
		ledgerMalformed: afterLedger.malformed,
		settings: afterSettings,
	});

	const text = changes.length > 0
		? `goal-refresh: re-read caches from disk — ${changes.length} change(s):\n${changes.map((c) => `  - ${c}`).join("\n")}`
		: "goal-refresh: no changes detected — caches were already current.";
	ctx.ui.notify(text, "info");
	core.scheduler.refreshSettings(ctx);
	core.updateUI(ctx);
}

/** Stable fingerprint of the effective settings (cache-served before invalidation). */
function settingsFingerprint(ctx: ExtensionContext): string {
	return JSON.stringify(loadGoalSettingsFileConfig(ctx.cwd));
}

export async function showGoalStatus(core: GoalCore, rawArgs: string, ctx: ExtensionContext): Promise<void> {
	core.reconcileFocusedGoalFromDisk(ctx);
	if (core.state.goal) core.syncGoalPromptFromDisk(ctx);
	const view = core.goalForDisplay() ?? core.state.goal;
	const otherCount = otherOpenGoalCount(core.goalsById, core.focusedGoalId);
	const verbose = /^\s*verbose\b/i.test(rawArgs);
	const health = /^\s*health\b/i.test(rawArgs);
	const ledger = readGoalLedger(ctx);
	const text = buildGoalStatusText({
		commands: core.loadedCommands,
		keybindings: loadGoalSettings(ctx.cwd).keybindings,
		maxAutonomousRuns: loadGoalSettings(ctx.cwd).maxAutonomousRuns,
		idleContinuationBackoff: loadGoalSettings(ctx.cwd).idleContinuationBackoff,
		goal: view,
		focused: view !== null && core.focusedGoalId === view.id,
		otherOpenGoals: otherCount,
		ledgerEvents: ledger.events,
		ledgerMalformed: ledger.malformed,
		verbose,
		health,
		activeFilePresent: health && view?.activePath
			? existsSync(goalStoragePath(ctx, view.activePath))
			: undefined,
		// Issue #30: checkpoint growth report (health view only, read-only).
		checkpointHealth: health
			? readSessionCheckpointHealth(
				(ctx.sessionManager as { getSessionFile?: () => string | undefined } | undefined)?.getSessionFile?.() ?? "",
			)
			: null,
		checkpointSessionFile: (ctx.sessionManager as { getSessionFile?: () => string | undefined } | undefined)?.getSessionFile?.(),
		// §13.2: effective settings with provenance appear only in verbose mode;
		// the standard mode stays free of settings noise (§13.1).
		settingsReport: verbose ? [...effectiveSettingsReport(ctx.cwd), `effective goal pool: ${goalStorageRoot(ctx)}`] : [],
	});
	ctx.ui.notify(text, "info");
	core.updateUI(ctx);
}
