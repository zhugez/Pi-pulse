import type { ThinkingLevel } from "../goal-settings.ts";

export interface AuditorProgress {
	/** Current tool being executed by the auditor, if any */
	currentTool?: string;
	/** Arguments passed to the current tool (truncated for display) */
	currentToolArgs?: string;
	/** When the current tool started (ms since epoch) */
	currentToolStartedAt?: number;
	/** Recent text output lines from the auditor's assistant messages */
	recentOutput: string[];
	/** Phase of the audit */
	phase: "running" | "tool_executing" | "producing_report" | "thinking" | "done";
	/** Elapsed ms since audit started */
	elapsedMs: number;
	/** Current step label shown to the user (e.g. "Inspecting files...") */
	label?: string;
	/** Completion percentage from 0 to 100 */
	percentage?: number;
}

export type AuditorProgressCallback = (progress: AuditorProgress) => void;

export interface GoalAuditorResult {
	approved: boolean;
	disapproved: boolean;
	output: string;
	model?: string;
	thinkingLevel?: ThinkingLevel;
	error?: string;
}

export function parseAuditorDecision(output: string): { approved: boolean; disapproved: boolean } {
	// The prompt contract: the verdict marker must be the FINAL line of the
	// report. Matching anywhere lets a prose mention of the marker (e.g. "I
	// would only emit <approved/> if ...") be misread as the verdict.
	const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
	const marker = lines[lines.length - 1];
	return { approved: marker === "<approved/>", disapproved: marker === "<disapproved/>" };
}

/** Stream previews need only the tail, not a split/copy of the full growing report. */
export function recentNonEmptyLines(text: string, limit: number): string[] {
	const lines: string[] = [];
	let end = text.length;
	while (end >= 0 && lines.length < limit) {
		const newline = end > 0 ? text.lastIndexOf("\n", end - 1) : -1;
		const line = text.slice(newline + 1, end);
		if (line.trim()) lines.push(line);
		if (newline < 0) break;
		end = newline;
	}
	return lines.reverse();
}

/** §60: human-readable labels for the auditor's read-only tool set. */
export function labelForReadOnlyTool(toolName: string): string {
	switch (toolName) {
		case "read": return "Inspecting files...";
		case "grep": return "Searching content...";
		case "find": return "Locating files...";
		case "ls": return "Listing directory...";
		case "bash": return "Running verification commands...";
		default: return `Inspecting (${toolName})...`;
	}
}

/** §60: rough phase estimate by tool kind (display only). */
export function estimateAuditProgress(toolName: string): number {
	switch (toolName) {
		case "read":
		case "ls":
		case "find":
			return 25;
		case "grep":
			return 50;
		case "bash":
			return 75;
		default:
			return 25;
	}
}
