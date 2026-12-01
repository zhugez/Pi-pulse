import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

// Pi loads context files only from the agent dir, the cwd and its ancestors.
// This adds the ones between the cwd and a file the model reads, once per context.
const NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];
const MAX_CHARS = 20_000;
const TAG = "subdirectory-context";
const MARK = new RegExp(`<${TAG} path=("(?:[^"\\\\]|\\\\.)*")>`, "g");

function real(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

function contextFileIn(dir: string): string | undefined {
	for (const name of NAMES) {
		const path = join(dir, name);
		try {
			if (statSync(path).isFile()) return path;
		} catch {}
	}
	return undefined;
}

/** Context files between `cwd` (exclusive) and the file's directory, outermost first. */
export function contextFilesFor(file: string, cwd: string, agentDir = getAgentDir()): string[] {
	const root = real(cwd);
	const target = real(file);
	if (!root || !target) return [];
	const agent = real(agentDir);
	const found: string[] = [];
	for (let dir = dirname(target); ; dir = dirname(dir)) {
		const rel = relative(root, dir);
		if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) break;
		// Dependencies ship their own agent instructions; they are not this project's.
		if (rel.split(sep).includes("node_modules") || dir === agent) continue;
		const path = contextFileIn(dir);
		if (path) found.unshift(path);
	}
	return found;
}

/** Resolve a read path the way Pi's read tool does for `@` and `~`. */
export function readPath(raw: unknown, cwd: string): string | undefined {
	if (typeof raw !== "string" || !raw) return undefined;
	let path = raw.startsWith("@") ? raw.slice(1) : raw;
	if (path === "~" || path.startsWith("~/")) path = join(homedir(), path.slice(1));
	return resolve(cwd, path);
}

function inContext(ctx: ExtensionContext): Set<string> {
	const seen = new Set<string>();
	for (const entry of ctx.sessionManager.buildContextEntries()) {
		if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
		for (const part of entry.message.content) {
			if (part.type !== "text") continue;
			for (const match of part.text.matchAll(MARK)) seen.add(JSON.parse(match[1]));
		}
	}
	return seen;
}

function render(path: string): string {
	let body: string;
	try {
		body = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
	} catch {
		return "";
	}
	if (body.length > MAX_CHARS) body = `${body.slice(0, MAX_CHARS)}\n[Truncated. Read ${path} for the rest.]`;
	return `<${TAG} path=${JSON.stringify(path)}>\n${body.trim()}\n</${TAG}>`;
}

export default function (pi: ExtensionAPI) {
	// Files found by reads inside other tools (codemode scripts), keyed by parent call id.
	const nested = new Map<string, string[]>();
	// Files added in this turn; parallel results are not in the session yet.
	const added = new Set<string>();

	pi.on("turn_start", () => {
		nested.clear();
		added.clear();
	});

	pi.on("tool_result", (event, ctx) => {
		if (process.env.PI_SUBDIR_CONTEXT === "0") return;
		const files =
			event.toolName === "read" && !event.isError ? contextFilesFor(readPath(event.input.path, ctx.cwd) ?? "", ctx.cwd) : [];
		if (event.parentToolCallId) {
			// A nested result goes to a script, which may parse it. Attach to the top-level result instead.
			if (files.length) nested.set(event.parentToolCallId, [...(nested.get(event.parentToolCallId) ?? []), ...files]);
			return;
		}
		for (const [parent, paths] of nested) {
			if (parent !== event.toolCallId && !parent.startsWith(event.toolCallId + "/")) continue;
			files.push(...paths);
			nested.delete(parent);
		}
		if (!files.length) return;
		const seen = inContext(ctx);
		const fresh = [...new Set(files)].filter(path => !seen.has(path) && !added.has(path));
		const blocks = fresh.map(render).filter(Boolean);
		if (!blocks.length) return;
		for (const path of fresh) added.add(path);
		const text = `Instructions from context files in the directories of the files you read. They apply to work in those directories:\n\n${blocks.join("\n\n")}`;
		return {
			content: [...event.content, { type: "text", text }],
			...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
		};
	});
}
