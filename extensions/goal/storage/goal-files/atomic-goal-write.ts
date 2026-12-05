import * as fs from "node:fs";
import { renameAtomicSync } from "../atomic-rename.ts";

/** Temp-file write + atomic rename that preserves an existing file's mode and refuses symlinks. */
export function writeGoalFileAtomicSync(filePath: string, relPath: string, content: string): void {
	const prior = statIfPresent(filePath);
	if (prior?.isSymbolicLink()) {
		throw new Error(`Refusing to write symlinked goal file: ${relPath}`);
	}
	const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	let fd: number | undefined;
	let created = false;
	try {
		fd = fs.openSync(tempPath, "wx", prior ? prior.mode & 0o777 : 0o666);
		created = true;
		// open() applies the process umask even when replacing an existing file.
		if (prior && process.platform !== "win32" && (prior.mode & 0o777 & process.umask())) fs.fchmodSync(fd, prior.mode & 0o777);
		fs.writeFileSync(fd, content, "utf8");
		fs.closeSync(fd);
		fd = undefined;
		renameAtomicSync(tempPath, filePath);
	} catch (error) {
		if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* best effort */ } }
		if (created) { try { fs.unlinkSync(tempPath); } catch { /* best effort */ } }
		throw error;
	}
}

/** One metadata read suffices for existence and symlink checks; retain real IO errors. */
export function statIfPresent(filePath: string): fs.Stats | undefined {
	try { return fs.lstatSync(filePath); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
