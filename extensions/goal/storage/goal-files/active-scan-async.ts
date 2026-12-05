import * as fs from "node:fs";
import { isExternalGoalStorage, type GoalStorageContext as GoalFileContext } from "../goal-root.ts";
import type { GoalRecord } from "../../goal-record.ts";
import { GOALS_DIR, isSafeActivePath, resolveGoalPath, sanitizeGoalPaths } from "./goal-paths.ts";

/** Parallel uncached scan: per-file lstat + read, seeding the caller's parse cache via parseGoalContentCached. */
export async function scanActiveGoalFilesAsync(
	ctx: GoalFileContext,
	root: string,
	parseGoalContentCached: (filePath: string, mtimeMs: number, size: number, content: string) => GoalRecord | null,
): Promise<Map<string, GoalRecord>> {
	let names: string[];
	try {
		const rootStat = await fs.promises.lstat(root);
		if (rootStat.isSymbolicLink()) { if (isExternalGoalStorage(ctx)) throw new Error(`Goal root is a symlink: ${root}`); return new Map(); }
		names = (await fs.promises.readdir(root))
			.filter((name) => /^active_goal_.*\.md$/.test(name))
			.sort((a, b) => a.localeCompare(b));
	} catch (error) {
		if (isExternalGoalStorage(ctx)) throw error;
		return new Map();
	}
	const parsed = await Promise.all(names.map(async (name): Promise<GoalRecord | null> => {
		const relPath = `${GOALS_DIR}/${name}`;
		if (!isSafeActivePath(ctx, relPath)) return null;
		const abs = resolveGoalPath(ctx, GOALS_DIR, relPath);
		try {
			const [stat, content] = await Promise.all([
				fs.promises.lstat(abs),
				fs.promises.readFile(abs, "utf8"),
			]);
			if (stat.isSymbolicLink()) return null;
			const parsed = parseGoalContentCached(abs, stat.mtimeMs, stat.size, content);
			if (!parsed || parsed.status === "complete") return null;
			return sanitizeGoalPaths(ctx, { ...parsed, activePath: relPath });
		} catch {
			return null;
		}
	}));
	const pool = new Map<string, GoalRecord>();
	for (const goal of parsed) {
		if (goal) pool.set(goal.id, goal);
	}
	return pool;
}
