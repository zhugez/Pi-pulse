import { pidAlive } from "../../shared/guards.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { renameAtomicSync } from "../storage/atomic-rename.ts";
import type { SettingsDiagnostic } from "./settings-types.ts";

export class SettingsMutationError extends Error {
	readonly diagnostics?: SettingsDiagnostic[];

	constructor(message: string, diagnostics?: SettingsDiagnostic[]) {
		super(message);
		this.name = "SettingsMutationError";
		this.diagnostics = diagnostics;
	}
}

export function sleepMs(ms: number): void {
	const buffer = new Int32Array(new SharedArrayBuffer(4));
	Atomics.wait(buffer, 0, 0, ms);
}

export interface PathLock {
	release(): void;
}

/**
 * Generic filesystem path lock (same discipline as the goal lock): atomic
 * create, bounded retries, stale-TTL/dead-pid recovery. Multiple Pi processes
 * may edit the same global file concurrently.
 */
export function acquirePathLock(
	lockPath: string,
	opts: { attempts?: number; retryMs?: number; staleTtlMs?: number } = {},
): PathLock {
	const attempts = opts.attempts ?? 200;
	const retryMs = opts.retryMs ?? 5;
	const ttlMs = opts.staleTtlMs ?? 30_000;
	fs.mkdirSync(path.dirname(lockPath), { recursive: true });
	const payload = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() });

	for (let attempt = 0; attempt < attempts; attempt += 1) {
		try {
			fs.writeFileSync(lockPath, payload, { flag: "wx" });
			let released = false;
			return {
				release(): void {
					if (released) return;
					released = true;
					try {
						fs.unlinkSync(lockPath);
					} catch {
						// Already removed by stale recovery elsewhere.
					}
				},
			};
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			try {
				const stat = fs.statSync(lockPath);
				let pid: number | undefined;
				try {
					pid = (JSON.parse(fs.readFileSync(lockPath, "utf8")) as Record<string, unknown>).pid as number | undefined;
				} catch {
					pid = undefined;
				}
				const stale = Date.now() - stat.mtimeMs > ttlMs || (typeof pid === "number" && !pidAlive(pid));
				if (stale) {
					try {
						fs.unlinkSync(lockPath);
					} catch {
						// Someone else recovered it first; retry.
					}
					continue;
				}
			} catch {
				// Lock vanished between EEXIST and stat (holder released): brief
				// backoff so we never busy-spin against the next holder.
				sleepMs(retryMs);
				continue;
			}
			sleepMs(retryMs);
		}
	}
	throw new SettingsMutationError(`Timed out acquiring the settings lock at ${lockPath}. Another writer may hold it.`);
}

export function refuseSymlinkTarget(target: string): void {
	try {
		if (fs.lstatSync(target).isSymbolicLink()) {
			throw new SettingsMutationError(`refusing symlink settings target: ${target}`);
		}
	} catch (err) {
		if (err instanceof SettingsMutationError) throw err;
		// Target does not exist yet — fine.
	}
}

export function atomicWriteJson(target: string, value: unknown, options: { defaultMode: number }): void {
	const parent = path.dirname(target);
	fs.mkdirSync(parent, { recursive: true });
	refuseSymlinkTarget(target);

	let mode = options.defaultMode;
	try {
		mode = fs.statSync(target).mode & 0o777;
	} catch {
		// New file: keep default mode.
	}

	const temp = path.join(parent, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
	let fd: number | undefined;
	try {
		fd = fs.openSync(temp, "wx", mode);
		fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, "utf8");
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		renameAtomicSync(temp, target);
	} catch (error) {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch { /* best effort */ }
		}
		try {
			fs.unlinkSync(temp);
		} catch { /* best effort */ }
		throw error;
	}
	try {
		fs.fsyncSync(fs.openSync(parent, "r"));
	} catch { /* directory fsync is platform-dependent; best effort */ }
}
