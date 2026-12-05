import { goalStoragePath, isExternalGoalStorage, type GoalStorageContext } from "./goal-root.ts";
import * as fs from "node:fs";
import { writeGoalFileAtomicSync, statIfPresent } from "./goal-files/atomic-goal-write.ts";
import { scanActiveGoalFilesAsync } from "./goal-files/active-scan-async.ts";
import { normalizeGoalRecord, normalizeRelPath, nowIso, type GoalRecord } from "../goal-record.ts";
import {
	ARCHIVED_GOALS_DIR,
	GOALS_DIR,
	activePathForGoal,
	archivedPathForGoal,
	ensureDirectory,
	isSafeActivePath,
	resolveGoalPath,
	sanitizeGoalPaths,
} from "./goal-files/goal-paths.ts";
import { extractObjectiveFromBody, findJsonObjectEnd, serializeGoalFile } from "./goal-files/goal-file-format.ts";
import {
	activeGoalNamesMatchAsync,
	activeGoalNamesMatchSync,
	hydratePoolFromSnapshot,
	readPoolSnapshotAsync,
	readPoolSnapshotSync,
	updatePoolSnapshotSync,
	writePoolSnapshotAsync,
	writePoolSnapshotSync,
} from "./goal-files/pool-snapshot.ts";

export {
	ARCHIVED_GOALS_DIR,
	GOALS_DIR,
	activePathForGoal,
	archivedPathForGoal,
	ensureDirectory,
	isSafeActivePath,
	isSafeArchivedPath,
	isSafeRelativeUnder,
	makeActiveGoalPath,
	makeArchivedGoalPath,
	resolveGoalPath,
	sanitizeGoalPaths,
	timestampForFile,
} from "./goal-files/goal-paths.ts";
export { extractObjectiveFromBody, findJsonObjectEnd, serializeGoalFile } from "./goal-files/goal-file-format.ts";

/**
 * Per-file parse cache (P1-1): keyed by (absolute path, mtime, size), so
 * steady-state parses of goal files cost one lstat instead of lstat+read+
 * JSON-parse. Every parse call site (pool scan, reconcile, merge-from-disk)
 * shares this cache; writers invalidate the entries they touch.
 */
interface GoalFileParseCacheEntry {
	mtimeMs: number;
	size: number;
	parsed: GoalRecord | null;
}

const goalFileParseCache = new Map<string, GoalFileParseCacheEntry>();

/** Directory listing cache (names only): keyed by (absolute path, dir mtime). */
interface GoalDirListingCacheEntry {
	mtimeMs: number;
	names: string[];
}

const goalDirListingCache = new Map<string, GoalDirListingCacheEntry>();

/**
 * Zero-op pool cache (NAF 2026-08-06): the fully-scanned active pool per
 * goals dir, served without any stat. Every extension write (atomic write /
 * unlink / archive) invalidates it, so extension-mediated changes are always
 * observed; external (non-extension) file edits go stale mid-session
 * (documented in the naf spec PRODUCT.md). The safety-critical persist path
 * re-reads the goal file directly (parseGoalFile, mtime-keyed) under the
 * lock, so cross-process revision conflicts are still detected.
 */
const goalPoolCache = new Map<string, Map<string, GoalRecord>>();

/**
 * Session boundary (session_start / resume): drop the zero-op pool cache so
 * a new session rescans the goal pool fresh from disk.
 */
export function invalidateGoalPoolCache(): void {
	goalPoolCache.clear();
}

function invalidateGoalPathCaches(filePath: string): void {
	goalFileParseCache.delete(filePath);
}

function invalidateGoalDirCache(root: string): void {
	goalDirListingCache.delete(root);
	goalPoolCache.delete(root);
}

export type GoalFileContext = GoalStorageContext;

export function atomicWriteGoalFile(ctx: GoalFileContext, rootRel: string, relPath: string, content: string): void {
	ensureDirectory(ctx, rootRel);
	const filePath = resolveGoalPath(ctx, rootRel, relPath);
	writeGoalFileAtomicSync(filePath, relPath, content);
	invalidateGoalPathCaches(filePath);
	invalidateGoalDirCache(goalStoragePath(ctx, rootRel));
}

export function safeUnlinkGoalFile(ctx: GoalFileContext, rootRel: string, relPath: string): void {
	const filePath = resolveGoalPath(ctx, rootRel, relPath);
	const stat = statIfPresent(filePath);
	if (stat && !stat.isSymbolicLink()) {
		fs.unlinkSync(filePath);
		invalidateGoalPathCaches(filePath);
		invalidateGoalDirCache(goalStoragePath(ctx, rootRel));
		if (rootRel === GOALS_DIR) {
			const root = goalStoragePath(ctx, GOALS_DIR);
			const normalized = normalizeRelPath(relPath);
			updatePoolSnapshotSync(ctx, root, (goals) => goals.filter((g) => normalizeRelPath(g.activePath ?? "") !== normalized));
		}
	}
}

export function parseGoalFile(filePath: string): GoalRecord | null {
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(filePath);
	} catch {
		goalFileParseCache.delete(filePath);
		return null;
	}
	if (stat.isSymbolicLink()) return null;
	const cached = goalFileParseCache.get(filePath);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		return cached.parsed;
	}
	let content: string;
	try {
		content = fs.readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
	return parseGoalContentCached(filePath, stat.mtimeMs, stat.size, content);
}

/**
 * Parse goal-file content and seed the P1-1 parse cache (shared by the sync
 * and the parallel async readers). Returns null for malformed content.
 */
export function parseGoalContentCached(filePath: string, mtimeMs: number, size: number, content: string): GoalRecord | null {
	const end = findJsonObjectEnd(content);
	if (end < 0) return null;
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(content.slice(0, end + 1)) as Record<string, unknown>;
	} catch {
		return null;
	}
	const objective = extractObjectiveFromBody(content.slice(end + 1)) ?? raw.objective;
	const parsed = normalizeGoalRecord({ ...raw, objective });
	goalFileParseCache.set(filePath, { mtimeMs, size, parsed });
	return parsed;
}

export function writeActiveGoalFile(ctx: GoalFileContext, current: GoalRecord): GoalRecord {
	const activePath = activePathForGoal(ctx, current);
	const next = sanitizeGoalPaths(ctx, { ...current, activePath, updatedAt: nowIso() });
	atomicWriteGoalFile(ctx, GOALS_DIR, activePath, serializeGoalFile(next));
	// Keep the persistent pool snapshot current (read-modify-write, best-effort).
	updatePoolSnapshotSync(ctx, goalStoragePath(ctx, GOALS_DIR), (goals) => {
		const rest = goals.filter((g) => g.id !== next.id);
		rest.push(next);
		return rest;
	});
	return next;
}

export function archiveGoalFile(ctx: GoalFileContext, current: GoalRecord): GoalRecord {
	const archivedPath = archivedPathForGoal(ctx, current);
	const next = sanitizeGoalPaths(ctx, { ...current, archivedPath, updatedAt: nowIso() });
	delete next.activePath;
	atomicWriteGoalFile(ctx, ARCHIVED_GOALS_DIR, archivedPath, serializeGoalFile(next));
	if (isSafeActivePath(ctx, current.activePath)) {
		try {
			safeUnlinkGoalFile(ctx, GOALS_DIR, current.activePath);
		} catch {}
	}
	return next;
}

export function mergeGoalPromptFromDisk(ctx: GoalFileContext, current: GoalRecord): GoalRecord {
	if (!isSafeActivePath(ctx, current.activePath)) return current;
	// NAF: the zero-op pool cache is the session view of the parsed goal file
	// (invalidated on every extension write) — source the objective from it so
	// the per-turn merge is 0 fs ops. When the cache is empty (cold or just
	// invalidated by a write), fall back to the mtime-keyed direct parse.
	const root = goalStoragePath(ctx, GOALS_DIR);
	const cached = goalPoolCache.get(root)?.get(current.id);
	if (cached) return { ...current, objective: cached.objective };
	try {
		const parsed = parseGoalFile(resolveGoalPath(ctx, GOALS_DIR, current.activePath));
		if (!parsed) return current;
		return { ...current, objective: parsed.objective };
	} catch {
		return current;
	}
}

export function readActiveGoalFiles(ctx: GoalFileContext): GoalRecord[] {
	const root = goalStoragePath(ctx, GOALS_DIR);
	const cachedPool = goalPoolCache.get(root);
	if (cachedPool) return Array.from(cachedPool.values());
	const goals = scanActiveGoalFiles(ctx, root);
	const pool = new Map<string, GoalRecord>();
	for (const goal of goals) pool.set(goal.id, goal);
	goalPoolCache.set(root, pool);
	return goals;
}

/** Uncached full scan (used when the zero-op pool cache is empty). */
function scanActiveGoalFiles(ctx: GoalFileContext, root: string): GoalRecord[] {
	let entries: string[];
	try {
		const rootStat = fs.lstatSync(root);
		if (rootStat.isSymbolicLink()) { if (isExternalGoalStorage(ctx)) throw new Error(`Goal root is a symlink: ${root}`); return []; }
		const cachedListing = goalDirListingCache.get(root);
		if (cachedListing && cachedListing.mtimeMs === rootStat.mtimeMs) {
			entries = cachedListing.names;
		} else {
			entries = fs.readdirSync(root)
				.filter((name) => /^active_goal_.*\.md$/.test(name))
				.sort((a, b) => a.localeCompare(b));
			goalDirListingCache.set(root, { mtimeMs: rootStat.mtimeMs, names: entries });
		}
	} catch (error) {
		if (isExternalGoalStorage(ctx)) throw error;
		return [];
	}
	return entries
		.map((name) => {
			const relPath = `${GOALS_DIR}/${name}`;
			if (!isSafeActivePath(ctx, relPath)) return null;
			const parsed = parseGoalFile(resolveGoalPath(ctx, GOALS_DIR, relPath));
			if (!parsed || parsed.status === "complete") return null;
			return sanitizeGoalPaths(ctx, { ...parsed, activePath: relPath });
		})
		.filter((goal): goal is GoalRecord => goal !== null);
}

export function readActiveGoalPoolView(ctx: GoalFileContext): ReadonlyMap<string, GoalRecord> {
 const root = goalStoragePath(ctx, GOALS_DIR);
 const cached = goalPoolCache.get(root);
 if (cached) return cached;
 const pool = readPoolWithSnapshotSync(ctx, root);
 goalPoolCache.set(root, pool);
 return pool;
}

export function readActiveGoalPool(ctx: GoalFileContext): Map<string, GoalRecord> {
	return new Map(readActiveGoalPoolView(ctx));
}

/** Cold pool read: serve the persisted snapshot when the goals dir is unchanged (2 ops),
 * or when only non-goal entries changed (ledger churn: one extra readdir to verify the
 * active_goal filename set is identical — catches external add/remove). Otherwise full
 * scan + re-snapshot (external goal add/remove or no snapshot yet). */
function readPoolWithSnapshotSync(ctx: GoalFileContext, root: string): Map<string, GoalRecord> {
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

/**
 * Parallel pool read (P1-7): fs.promises-based readdir + per-file stat/read
 * in parallel, seeding the P1-1 parse cache so subsequent sync reads hit it.
 * Used by session startup rehydration (loadState). NAF: serves the zero-op
 * pool cache when present; a cold read populates it so subsequent sync reads
 * (reconcile, get_goal, prompts) are zero-op.
 */
export async function readActiveGoalPoolAsync(ctx: GoalFileContext): Promise<Map<string, GoalRecord>> {
	const root = goalStoragePath(ctx, GOALS_DIR);
	const cachedPool = goalPoolCache.get(root);
	if (cachedPool) return new Map(cachedPool);
	const pool = await readPoolWithSnapshotAsync(ctx, root);
	goalPoolCache.set(root, pool);
	return new Map(pool);
}

async function readPoolWithSnapshotAsync(ctx: GoalFileContext, root: string): Promise<Map<string, GoalRecord>> {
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
