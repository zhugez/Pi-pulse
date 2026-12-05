import * as fs from "node:fs";
import * as path from "node:path";
import { goalPoolSnapshotPath, isExternalGoalStorage, ensureGoalStorageDirectory, type GoalStorageContext as GoalFileContext } from "../goal-root.ts";
import { renameAtomic, renameAtomicSync } from "../atomic-rename.ts";
import { normalizeGoalRecord, normalizeRelPath, type GoalRecord } from "../../goal-record.ts";

// ── Persistent pool snapshot (NAF cold-start, 2026-08-06) ───────────────────
// The zero-op pool cache is in-memory; a fresh process (new session) has no
// cache, so a cold pool read re-scanned every goal file (2 fs ops per goal).
// The snapshot persists the pool as ONE file, so a cold read is
// lstat(root) + readFile(snapshot) = 2 ops total, and every extension write
// keeps it current (read-modify-write, +4 ops per mutation — mutations are
// write-floor-exempt in the bench).
//
// Freshness: the snapshot records the goals-dir mtime; if the dir mtime
// changed (goal files added/removed — including external edits), the
// snapshot is invalidated and a full scan re-syncs it. In-place content
// edits to a goal file do NOT change the dir mtime, so a cold read may serve
// the last extension-written snapshot until the next extension write or
// mtime-changing change — the same staleness class as the in-memory pool
// cache's documented mid-session behavior (external hand-edits go stale;
// the safety-critical persist path still re-reads the goal file directly
// via parseGoalFile, mtime-keyed, so cross-process conflicts are detected).
export interface PoolSnapshot {
	version: 1;
	dirMtimeMs: number;
	goals: GoalRecord[];
}

const POOL_SNAPSHOT_LEGACY_NAME = ".goals-pool-snapshot.json";

function poolSnapshotLegacyPath(root: string): string {
	return path.join(root, POOL_SNAPSHOT_LEGACY_NAME);
}

/** Read + validate the snapshot; null when missing/corrupt/unsupported. */
export function readPoolSnapshotSync(ctx: GoalFileContext, root: string): PoolSnapshot | null {
	const parsed = tryParsePoolSnapshotSync(goalPoolSnapshotPath(ctx));
	if (parsed) return parsed;
	// One-time migration fallback: a snapshot written before 2026-08-09 lives
	// inside the goals dir; keep serving it until the next write replaces it.
	return tryParsePoolSnapshotSync(poolSnapshotLegacyPath(root));
}

function tryParsePoolSnapshotSync(filePath: string): PoolSnapshot | null {
	try {
		const data = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PoolSnapshot>;
		if (data.version === 1 && Array.isArray(data.goals) && typeof data.dirMtimeMs === "number") {
			return data as PoolSnapshot;
		}
	} catch {
		// missing or corrupt — caller falls back to a full scan
	}
	return null;
}

export async function readPoolSnapshotAsync(ctx: GoalFileContext, root: string): Promise<PoolSnapshot | null> {
	const parsed = await tryParsePoolSnapshotAsync(goalPoolSnapshotPath(ctx));
	if (parsed) return parsed;
	return tryParsePoolSnapshotAsync(poolSnapshotLegacyPath(root));
}

async function tryParsePoolSnapshotAsync(filePath: string): Promise<PoolSnapshot | null> {
	try {
		const data = JSON.parse(await fs.promises.readFile(filePath, "utf8")) as Partial<PoolSnapshot>;
		if (data.version === 1 && Array.isArray(data.goals) && typeof data.dirMtimeMs === "number") {
			return data as PoolSnapshot;
		}
	} catch {
		return null;
	}
	return null;
}

export function hydratePoolFromSnapshot(snapshot: PoolSnapshot): Map<string, GoalRecord> {
	const pool = new Map<string, GoalRecord>();
	for (const raw of snapshot.goals) {
		const goal = normalizeGoalRecord(raw);
		if (!goal || goal.status === "complete") continue;
		pool.set(goal.id, goal);
	}
	return pool;
}

/** Best-effort atomic snapshot write (temp + rename). */
export function writePoolSnapshotSync(ctx: GoalFileContext, root: string, goals: GoalRecord[]): void {
	try {
		const rootStat = fs.lstatSync(root);
		const snapshot: PoolSnapshot = { version: 1, dirMtimeMs: rootStat.mtimeMs, goals };
		if (isExternalGoalStorage(ctx)) ensureGoalStorageDirectory(ctx, ".pi/goals/.metadata");
		const target = goalPoolSnapshotPath(ctx);
		const tempPath = `${target}.${process.pid}.${Date.now()}.tmp`;
		fs.writeFileSync(tempPath, JSON.stringify(snapshot), "utf8");
		try { renameAtomicSync(tempPath, target); }
		catch (error) { try { fs.unlinkSync(tempPath); } catch { /* best effort */ } throw error; }
		removeLegacyPoolSnapshot(root);
	} catch {
		// best-effort: a missing/stale snapshot just costs a full scan next cold read
	}
}

export async function writePoolSnapshotAsync(ctx: GoalFileContext, root: string, goals: GoalRecord[]): Promise<void> {
	try {
		const rootStat = await fs.promises.lstat(root);
		const snapshot: PoolSnapshot = { version: 1, dirMtimeMs: rootStat.mtimeMs, goals };
		if (isExternalGoalStorage(ctx)) ensureGoalStorageDirectory(ctx, ".pi/goals/.metadata");
		const target = goalPoolSnapshotPath(ctx);
		const tempPath = `${target}.${process.pid}.${Date.now()}.tmp`;
		await fs.promises.writeFile(tempPath, JSON.stringify(snapshot), "utf8");
		try { await renameAtomic(tempPath, target); }
		catch (error) { try { await fs.promises.unlink(tempPath); } catch { /* best effort */ } throw error; }
		removeLegacyPoolSnapshot(root);
	} catch {
		// best-effort
	}
}

/** Merge a delta (written goal or removal) into the persisted snapshot. */
export function updatePoolSnapshotSync(ctx: GoalFileContext, root: string, mutate: (goals: GoalRecord[]) => GoalRecord[]): void {
	const snapshot = readPoolSnapshotSync(ctx, root);
	if (!snapshot) return; // no snapshot yet — next cold read does a full scan + write
	snapshot.goals = mutate(Array.from(hydratePoolFromSnapshot(snapshot).values()));
	try {
		const rootStat = fs.lstatSync(root);
		snapshot.dirMtimeMs = rootStat.mtimeMs;
		if (isExternalGoalStorage(ctx)) ensureGoalStorageDirectory(ctx, ".pi/goals/.metadata");
		const target = goalPoolSnapshotPath(ctx);
		const tempPath = `${target}.${process.pid}.${Date.now()}.tmp`;
		fs.writeFileSync(tempPath, JSON.stringify(snapshot), "utf8");
		try { renameAtomicSync(tempPath, target); }
		catch (error) { try { fs.unlinkSync(tempPath); } catch { /* best effort */ } throw error; }
		removeLegacyPoolSnapshot(root);
	} catch {
		// best-effort
	}
}

/** Best-effort removal of the legacy in-dir snapshot after the first new-location write. */
function removeLegacyPoolSnapshot(root: string): void {
	try {
		fs.unlinkSync(poolSnapshotLegacyPath(root));
	} catch {
		// already absent
	}
}

/** True when the snapshot's goal filename set equals the goals dir's active_goal files. */
export function activeGoalNamesMatchSync(root: string, snapshot: PoolSnapshot): boolean {
	try {
		return activeGoalNamesMatch(fs.readdirSync(root), snapshot);
	} catch {
		return false;
	}
}

export async function activeGoalNamesMatchAsync(root: string, snapshot: PoolSnapshot): Promise<boolean> {
	try {
		return activeGoalNamesMatch(await fs.promises.readdir(root), snapshot);
	} catch {
		return false;
	}
}

function activeGoalNamesMatch(names: string[], snapshot: PoolSnapshot): boolean {
	const remaining = new Set(names.filter(name => /^active_goal_.*\.md$/.test(name)));
	for (const goal of snapshot.goals) {
		const name = path.posix.basename(normalizeRelPath(goal.activePath ?? ""));
		if (/^active_goal_.*\.md$/.test(name) && !remaining.delete(name)) return false;
	}
	return remaining.size === 0;
}
