import * as fs from "node:fs";
import type { GoalStorageContext as GoalFileContext } from "../goal-root.ts";
import type { GoalRecord } from "../../goal-record.ts";
import { scanActiveGoalFilesAsync } from "./active-scan-async.ts";
import {
	activeGoalNamesMatchAsync,
	activeGoalNamesMatchSync,
	hydratePoolFromSnapshot,
	readPoolSnapshotAsync,
	readPoolSnapshotSync,
	writePoolSnapshotAsync,
	writePoolSnapshotSync,
} from "./pool-snapshot.ts";

/** Cold pool read: serve the persisted snapshot when the goals dir is unchanged (2 ops),
 * or when only non-goal entries changed (ledger churn: one extra readdir to verify the
 * active_goal filename set is identical — catches external add/remove). Otherwise full
 * scan + re-snapshot (external goal add/remove or no snapshot yet). */
export function readPoolWithSnapshotSync(
	ctx: GoalFileContext,
	root: string,
	scanActiveGoalFiles: (ctx: GoalFileContext, root: string) => GoalRecord[],
): Map<string, GoalRecord> {
	let rootStat: fs.Stats | null = null;
	try {
		rootStat = fs.lstatSync(root);
	} catch {
		rootStat = null;
	}
	if (rootStat && !rootStat.isSymbolicLink()) {
		const snapshot = readPoolSnapshotSync(ctx, root);
		if (snapshot) {
			if (snapshot.dirMtimeMs === rootStat.mtimeMs || activeGoalNamesMatchSync(root, snapshot)) {
				return hydratePoolFromSnapshot(snapshot);
			}
		}
	}
	const pool = new Map<string, GoalRecord>();
	for (const goal of scanActiveGoalFiles(ctx, root)) {
		pool.set(goal.id, goal);
	}
	writePoolSnapshotSync(ctx, root, Array.from(pool.values()));
	return pool;
}

export async function readPoolWithSnapshotAsync(
	ctx: GoalFileContext,
	root: string,
	parseGoalContentCached: (filePath: string, mtimeMs: number, size: number, content: string) => GoalRecord | null,
): Promise<Map<string, GoalRecord>> {
	let rootStat: fs.Stats | null = null;
	try {
		rootStat = await fs.promises.lstat(root);
	} catch {
		rootStat = null;
	}
	if (rootStat && !rootStat.isSymbolicLink()) {
		const snapshot = await readPoolSnapshotAsync(ctx, root);
		if (snapshot) {
			if (snapshot.dirMtimeMs === rootStat.mtimeMs || (await activeGoalNamesMatchAsync(root, snapshot))) {
				return hydratePoolFromSnapshot(snapshot);
			}
		}
	}
	const pool = await scanActiveGoalFilesAsync(ctx, root, parseGoalContentCached);
	await writePoolSnapshotAsync(ctx, root, Array.from(pool.values()));
	return pool;
}
