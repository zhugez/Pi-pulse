import * as os from "node:os";
import * as path from "node:path";
import { GOAL_SETTINGS_FILE_NAME, LEGACY_GOAL_SETTINGS_FILE_NAME, PI_GOAL_SETTINGS_FILE_ENV, PI_GOAL_GLOBAL_SETTINGS_FILE_ENV } from "./settings-types.ts";
import { asNonEmptyString } from "./settings-values.ts";

// ── pure path resolution ────────────────────────────────────────────────────

/** Resolve the pi agent dir honoring PI_CODING_AGENT_DIR (absolute or ~-relative to homeDir). */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
	const override = asNonEmptyString(env.PI_CODING_AGENT_DIR);
	if (override) {
		return path.isAbsolute(override) ? path.normalize(override) : path.resolve(homeDir, override);
	}
	return path.join(homeDir, ".pi", "agent");
}

/**
 * Global settings path: PI_GOAL_GLOBAL_SETTINGS_FILE if set (absolute or
 * relative to homeDir), else <agentDir>/goal-settings.json.
 */
export function goalGlobalSettingsPath(env: NodeJS.ProcessEnv = process.env, homeDir: string = os.homedir()): string {
	const override = asNonEmptyString(env[PI_GOAL_GLOBAL_SETTINGS_FILE_ENV]);
	if (override) {
		return path.isAbsolute(override) ? path.normalize(override) : path.resolve(homeDir, override);
	}
	return path.join(resolveAgentDir(env, homeDir), GOAL_SETTINGS_FILE_NAME);
}

/**
 * Project settings path: PI_GOAL_SETTINGS_FILE if set (absolute or relative
 * to cwd), else <cwd>/.pi/goal-settings.json.
 */
export function goalSettingsPath(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
	const override = asNonEmptyString(env[PI_GOAL_SETTINGS_FILE_ENV]);
	if (override) {
		return path.isAbsolute(override) ? override : path.join(cwd, override);
	}
	return path.join(cwd, ".pi", GOAL_SETTINGS_FILE_NAME);
}

/**
 * Pre-rename settings file next to `target`, or null when the path is an
 * explicit override (env) or is not the canonical settings name.
 */
export function legacySettingsPathFor(target: string): string | null {
	if (path.basename(target) !== GOAL_SETTINGS_FILE_NAME) return null;
	return path.join(path.dirname(target), LEGACY_GOAL_SETTINGS_FILE_NAME);
}
