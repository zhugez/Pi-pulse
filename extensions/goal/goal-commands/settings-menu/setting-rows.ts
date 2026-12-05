import type { GoalSettings } from "../../goal-settings.ts";

/**
 * One declarative row table for the settings menu (follow-up Stage 1).
 * Rendering and dispatch both derive from SETTING_ROWS so the displayed
 * fields and the selectable fields can never drift apart. Rows are grouped
 * into sections (Goal behavior / Task tracking / Completion auditor). All
 * eight persisted fields are present and operable.
 */
export type SettingRow = {
	key: keyof GoalSettings | string;
	label: string;
	section: "Goal behavior" | "Task tracking" | "Completion auditor" | "Blocker Oracle" | "Advanced execution";
	kind: "boolean" | "modelSelector" | "thinking" | "positiveInteger";
	/** Settings path for the mutation (defaults to [key]). */
	path?: string[];
	help?: string;
};

export const SETTING_ROWS: readonly SettingRow[] = [
	{ key: "autoSelectSingleGoal", label: "autoSelectSingleGoal", section: "Goal behavior", kind: "boolean" },
	{ key: "hideUnfocusedBanner", label: "hideUnfocusedBanner", section: "Goal behavior", kind: "boolean" },
	{ key: "hideUnfocusedPrompt", label: "hideUnfocusedPrompt", section: "Goal behavior", kind: "boolean" },
	{ key: "disableContracts", label: "disableContracts", section: "Goal behavior", kind: "boolean" },
	{ key: "strictExecutionContract", label: "explicit execution contracts (opt-in)", section: "Goal behavior", kind: "boolean" },
	{ key: "maxAutonomousRuns", label: "autonomous run allowance", section: "Goal behavior", kind: "positiveInteger" },
	{ key: "showAutonomousRuns", label: "show autonomous runs line", section: "Goal behavior", kind: "boolean" },
	{ key: "showContextUsage", label: "show context usage line", section: "Goal behavior", kind: "boolean" },
	{ key: "stallTimeoutMinutes", label: "stall timeout (minutes)", section: "Goal behavior", kind: "positiveInteger" },
	{ key: "objectiveMaxChars", label: "max objective length (0 = none)", section: "Goal behavior", kind: "positiveInteger" },
	{ key: "idleContinuationBackoff", label: "slow repeated idle replies (opt-in)", section: "Advanced execution", kind: "boolean",
		help: "Slows repeated replies without recognized work. May delay reasoning or custom tools. For a hard stop, set an autonomous run allowance." },
	{ key: "disableTasks", label: "disableTasks", section: "Task tracking", kind: "boolean" },
	{ key: "subtaskDepth", label: "subtaskDepth", section: "Task tracking", kind: "positiveInteger" },
	{ key: "disabled", label: "auditor disabled", section: "Completion auditor", kind: "boolean" },
	{ key: "provider", label: "provider", section: "Completion auditor", kind: "modelSelector" },
	{ key: "model", label: "model", section: "Completion auditor", kind: "modelSelector" },
	{ key: "thinkingLevel", label: "thinking_level", section: "Completion auditor", kind: "thinking" },
	// Issue #26: opt-in blocker Oracle. Disabled by default; provider/model
	// must BOTH be set explicitly — the executor model is never used silently.
	{ key: "oracleEnabled", label: "oracle enabled", section: "Blocker Oracle", kind: "boolean", path: ["oracle", "enabled"] },
	{ key: "oracleProviderModel", label: "oracle provider/model", section: "Blocker Oracle", kind: "modelSelector", path: ["oracle"] },
	{ key: "oracleThinkingLevel", label: "oracle thinking_level", section: "Blocker Oracle", kind: "thinking", path: ["oracle", "thinkingLevel"] },
	{ key: "oracleProjectResources", label: "oracle project resources", section: "Blocker Oracle", kind: "boolean", path: ["oracle", "projectResources"] },
	{ key: "oracleMaxFailedAttemptsPerBlocker", label: "max failed attempts per blocker", section: "Blocker Oracle", kind: "positiveInteger", path: ["oracle", "maxFailedAttemptsPerBlocker"] },
];

export function settingsValue(config: GoalSettings, key: keyof GoalSettings | string): string {
	if (key === "idleContinuationBackoff" || key === "strictExecutionContract" || key === "disabled" || key === "disableTasks" || key === "disableContracts" || key === "autoSelectSingleGoal" || key === "auditorProjectResources" || key === "hideUnfocusedBanner" || key === "hideUnfocusedPrompt" || key === "showAutonomousRuns" || key === "showContextUsage") {
		return config[key] === true ? "true" : "false";
	}
	if (key === "subtaskDepth") return config.subtaskDepth !== undefined ? String(config.subtaskDepth) : "1";
	if (key === "maxAutonomousRuns") return config.maxAutonomousRuns === 0 ? "0 (disabled)" : String(config.maxAutonomousRuns ?? "unlimited (default)");
	if (key === "stallTimeoutMinutes") return config.stallTimeoutMinutes !== undefined ? String(config.stallTimeoutMinutes) : "0";
	if (key === "objectiveMaxChars") return config.objectiveMaxChars !== undefined ? String(config.objectiveMaxChars) : "0";
	if (key === "keybindings") return config.keybindings ? `${config.keybindings.dashboard.toggleExpand}, ${config.keybindings.dashboard.scrollUp}, ${config.keybindings.dashboard.scrollDown}` : "(default)";
	const value = (config as Record<string, unknown>)[key];
	return typeof value === "string" ? value : "(default)";
}
