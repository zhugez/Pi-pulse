/**
 * Layered global goal settings (clean rewrite of PR #27).
 *
 * Resolution order (per leaf):
 *
 *     environment > project layer > global layer > defaults
 *
 * Files:
 *
 *     global:  ${PI_CODING_AGENT_DIR:-~/.pi/agent}/goal-settings.json
 *     project: <cwd>/.pi/goal-settings.json
 *
 * The pre-rename file name (pi-goal-x-settings.json) is still read when the
 * new file is absent, so existing installs keep their settings; the next save
 * writes the new name and the legacy file is simply ignored.
 *
 * Overrides: PI_GOAL_GLOBAL_SETTINGS_FILE, PI_GOAL_SETTINGS_FILE, and the
 * per-setting PI_GOAL_* variables.
 *
 * Two distinct types (never one interface for both): GoalSettingsLayer is the
 * SPARSE file content (booleans tri-state, 0 meaningful); GoalSettings is the
 * RESOLVED runtime value with concrete defaults. Layer files are parsed into
 * diagnostics rather than rejected wholesale — unknown keys are reported, and
 * every valid known key still applies.
 *
 * Mutations go through mutateSettingsLayer(): fresh re-read under a filesystem
 * path lock, structured-clone apply, atomic same-dir temp+rename write with
 * mode preservation — concurrent processes never lose each other's keys.
 */

import { GOAL_COMMANDS, GOAL_KEY_ACTIONS, type GoalKeybinding } from "./goal-controls.ts";
import { DEFAULT_GOAL_KEYBINDINGS, formatGoalKeybinding } from "./settings/settings-keybindings.ts";
import type { GoalDashboardKeybindings, GoalDashboardKeybindingsLayer, GoalKeybindings, GoalKeybindingsLayer } from "./settings/settings-keybindings.ts";
import { GOAL_SETTINGS_FILE_NAME, LEGACY_GOAL_SETTINGS_FILE_NAME, GOAL_THINKING_LEVELS, DEFAULT_NETWORK_RECOVERY_MAX_DELAY_MS, PI_GOAL_SETTINGS_FILE_ENV, PI_GOAL_GLOBAL_SETTINGS_FILE_ENV } from "./settings/settings-types.ts";
import type { ThinkingLevel, GoalSettingsResolvedShape, GoalOracleSettingsLayer, ResolvedGoalOracleSettings, GoalNetworkRecoverySettingsLayer, ResolvedGoalNetworkRecoverySettings, GoalSettingsLayer, ResolvedGoalSettingsShape, ResolvedGoalSettings, GoalSettings, SettingsScope, SettingsDiagnosticCode, SettingsDiagnostic, SettingsLayerRead, SettingsSource, ResolvedSetting, SettingsSnapshot } from "./settings/settings-types.ts";
import { resolveAgentDir, goalGlobalSettingsPath, goalSettingsPath } from "./settings/settings-paths.ts";
import { parseSettingsLayer, parseGoalSettings } from "./settings/settings-parse.ts";
import { invalidateGoalSettingsCache, readSettingsLayer, loadGoalSettingsFileConfig } from "./settings/settings-layers.ts";
import { SettingsMutationError, acquirePathLock } from "./settings/settings-file-io.ts";
import { mutateSettingsLayer, saveGoalSettingsFileConfig } from "./settings/settings-mutation.ts";
import type { SettingsMutation, MutateSettingsInput } from "./settings/settings-mutation.ts";
import { loadSettingsSnapshot, loadGoalSettings } from "./settings/settings-resolve.ts";
export { loadSettingsSnapshot, loadGoalSettings };
export type { ThinkingLevel, GoalSettingsResolvedShape, GoalOracleSettingsLayer, ResolvedGoalOracleSettings, GoalNetworkRecoverySettingsLayer, ResolvedGoalNetworkRecoverySettings, GoalSettingsLayer, ResolvedGoalSettingsShape, ResolvedGoalSettings, GoalSettings, SettingsScope, SettingsDiagnosticCode, SettingsDiagnostic, SettingsLayerRead, SettingsSource, ResolvedSetting, SettingsSnapshot };
export { DEFAULT_GOAL_KEYBINDINGS, formatGoalKeybinding };
export type { GoalDashboardKeybindings, GoalDashboardKeybindingsLayer, GoalKeybindings, GoalKeybindingsLayer };
export { mutateSettingsLayer, saveGoalSettingsFileConfig };
export type { SettingsMutation, MutateSettingsInput };
export { SettingsMutationError, acquirePathLock };
export { invalidateGoalSettingsCache, readSettingsLayer, loadGoalSettingsFileConfig };
export { parseSettingsLayer, parseGoalSettings };
export { resolveAgentDir, goalGlobalSettingsPath, goalSettingsPath };
export { GOAL_SETTINGS_FILE_NAME, LEGACY_GOAL_SETTINGS_FILE_NAME, GOAL_THINKING_LEVELS, DEFAULT_NETWORK_RECOVERY_MAX_DELAY_MS, PI_GOAL_SETTINGS_FILE_ENV, PI_GOAL_GLOBAL_SETTINGS_FILE_ENV };

// ── reporting ───────────────────────────────────────────────────────────────

/**
 * E2: which env var (if any) overrides a settings key's effective value.
 */
export function envOverrideFor(key: keyof GoalSettings | "settingsFile", env: NodeJS.ProcessEnv = process.env): string | null {
	if (key === "goalsRoot" && env.PI_GOAL_ROOT !== undefined) return "PI_GOAL_ROOT";
	if (key === "disableTasks" && env.PI_GOAL_DISABLE_TASKS !== undefined) return "PI_GOAL_DISABLE_TASKS";
	if (key === "disableContracts" && env.PI_GOAL_DISABLE_CONTRACTS !== undefined) return "PI_GOAL_DISABLE_CONTRACTS";
	if (key === "objectiveMaxChars" && env.PI_GOAL_OBJECTIVE_MAX_CHARS !== undefined) return "PI_GOAL_OBJECTIVE_MAX_CHARS";
	if (key === "networkRecovery") {
		if (env.PI_GOAL_NETWORK_RECOVERY_MAX_ATTEMPTS !== undefined) return "PI_GOAL_NETWORK_RECOVERY_MAX_ATTEMPTS";
		if (env.PI_GOAL_NETWORK_RECOVERY_MAX_DELAY_MS !== undefined) return "PI_GOAL_NETWORK_RECOVERY_MAX_DELAY_MS";
	}
	if (key === "settingsFile" && env[PI_GOAL_SETTINGS_FILE_ENV] !== undefined) return PI_GOAL_SETTINGS_FILE_ENV;
	return null;
}

/**
 * E2: effective-settings report with per-leaf provenance
 * (environment > project > global > default), surfaced by /goal-status.
 */
export function effectiveSettingsReport(cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
	const snapshot = loadSettingsSnapshot(cwd, env);
	const lines = ["Settings (provenance):"];
	const rows: Array<{ key: string; label: string; format: () => string }> = [
		{ key: "autoSelectSingleGoal", label: "autoSelectSingleGoal", format: () => String(snapshot.value.autoSelectSingleGoal) },
		{ key: "disableContracts", label: "disableContracts", format: () => String(snapshot.value.disableContracts) },
		{ key: "disableTasks", label: "disableTasks", format: () => String(snapshot.value.disableTasks) },
		{ key: "subtaskDepth", label: "subtaskDepth", format: () => String(snapshot.value.subtaskDepth) },
		{ key: "disabled", label: "auditor disabled", format: () => String(snapshot.value.disabled) },
		{ key: "provider", label: "provider", format: () => snapshot.value.provider ?? "(default)" },
		{ key: "model", label: "model", format: () => snapshot.value.model ?? "(default)" },
		{ key: "thinkingLevel", label: "thinking_level", format: () => snapshot.value.thinkingLevel ?? "(default)" },
		{ key: "auditorProjectResources", label: "auditor project resources", format: () => String(snapshot.value.auditorProjectResources) },
		{ key: "hideUnfocusedBanner", label: "hide unfocused banner", format: () => String(snapshot.value.hideUnfocusedBanner) },
		{ key: "showAutonomousRuns", label: "show autonomous runs line", format: () => String(snapshot.value.showAutonomousRuns) },
		{ key: "showContextUsage", label: "show context usage line", format: () => String(snapshot.value.showContextUsage) },
		{ key: "goalsRoot", label: "goals root (reload to change)", format: () => snapshot.value.goalsRoot ?? ".pi/goals" },
		{ key: "hideUnfocusedPrompt", label: "hide unfocused prompt", format: () => String(snapshot.value.hideUnfocusedPrompt) },
		{ key: "idleContinuationBackoff", label: "slow repeated idle replies (opt-in)", format: () => String(snapshot.value.idleContinuationBackoff) },
		{ key: "strictExecutionContract", label: "explicit execution contracts (opt-in)", format: () => String(snapshot.value.strictExecutionContract) },
		{ key: "maxAutonomousRuns", label: "autonomous run allowance", format: () => snapshot.value.maxAutonomousRuns === 0 ? "0 (disabled)" : String(snapshot.value.maxAutonomousRuns ?? "unlimited (default)") },
		{ key: "stallTimeoutMinutes", label: "stall timeout (minutes)", format: () => String(snapshot.value.stallTimeoutMinutes) },
		{ key: "objectiveMaxChars", label: "max objective length (0 = none)", format: () => String(snapshot.value.objectiveMaxChars) },
		{ key: "networkRecovery", label: "network recovery attempts (0 = unbounded)", format: () => String(snapshot.value.networkRecovery?.maxAttempts ?? 0) },
		{ key: "networkRecovery", label: "network recovery max delay (ms)", format: () => String(snapshot.value.networkRecovery?.maxDelayMs ?? DEFAULT_NETWORK_RECOVERY_MAX_DELAY_MS) },
		{ key: "pauseOrder", label: "pause order", format: () => snapshot.value.pauseOrder ?? "together" },
		{ key: "keybindings", label: "dashboard keybindings", format: () => `${snapshot.value.keybindings!.dashboard.toggleExpand}, ${snapshot.value.keybindings!.dashboard.scrollUp}, ${snapshot.value.keybindings!.dashboard.scrollDown}` },
	];
	for (const row of rows) {
		const resolved = snapshot.provenance.get(row.key);
		let source: string;
		if (resolved?.source === "environment") source = `env (${resolved.envVar})`;
		else source = resolved?.source ?? "default";
		lines.push(`  ${row.label}: ${row.format()} (${source})`);
	}
	for (const [id] of GOAL_COMMANDS) {
		const source = snapshot.provenance.get(`commands.${id}`)?.source ?? "default";
		lines.push(`  ${id}: ${(snapshot.provenance.get(`commands.${id}`)?.value as string[]).map(route => `/${route}`).join(", ") || "disabled"} (${source})`);
	}
	for (const action of GOAL_KEY_ACTIONS) {
		const source = snapshot.provenance.get(action.path.join("."));
		lines.push(`  ${action.label}: ${formatGoalKeybinding(source?.value as GoalKeybinding)} (${source?.source ?? "default"})`);
	}
	lines.push(`  project settings file: ${snapshot.project.path}`);
	lines.push(`  global settings file: ${snapshot.global.path}`);
	const fileOverride = envOverrideFor("settingsFile", env);
	if (fileOverride) lines.push(`  (settings file overridden by ${fileOverride})`);
	return lines;
}

export function isAuditorEnabledByDefault(settings: GoalSettings): boolean {
	return settings.disabled !== true;
}
