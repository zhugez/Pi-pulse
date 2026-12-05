import { loadSettingsSnapshot } from "./settings-resolve.ts";
import type { ThinkingLevel, ResolvedGoalOracleSettings, ResolvedGoalNetworkRecoverySettings, GoalSettingsLayer, GoalSettings, SettingsScope, SettingsSnapshot } from "./settings-types.ts";
import { goalGlobalSettingsPath, goalSettingsPath } from "./settings-paths.ts";
import { parseSettingsLayer } from "./settings-parse.ts";
import { invalidateSettingsCachePath, readSettingsLayerFresh } from "./settings-layers.ts";
import { SettingsMutationError, acquirePathLock, atomicWriteJson } from "./settings-file-io.ts";

// ── conflict-safe scoped mutation ───────────────────────────────────────────

export type SettingsMutation =
	| { op: "set"; path: readonly string[]; value: unknown }
	| { op: "unset"; path: readonly string[] };

export interface MutateSettingsInput {
	scope: SettingsScope;
	cwd: string;
	env?: NodeJS.ProcessEnv;
	mutation: SettingsMutation;
	/** Optional UI validation, run against the fresh layer while its write lock is held. */
	validate?: (next: GoalSettingsLayer, current: GoalSettingsLayer) => void;
}

export function applyPathMutation(layer: GoalSettingsLayer, mutation: SettingsMutation): void {
	if (mutation.path.length === 0) throw new SettingsMutationError("empty settings path");
	let container: Record<string, unknown> = layer as unknown as Record<string, unknown>;
	for (let i = 0; i < mutation.path.length - 1; i += 1) {
		const key = mutation.path[i]!;
		const next = container[key];
		if (!next || typeof next !== "object") {
			if (mutation.op === "unset") return; // nothing to unset
			container[key] = {};
		}
		container = container[key] as Record<string, unknown>;
	}
	const last = mutation.path[mutation.path.length - 1]!;
	// thinkingLevel/thinking_level are accepted aliases on read; writes operate
	// on BOTH spellings so unset clears hand-edited variants too.
	if (last === "thinkingLevel" || last === "thinking_level") {
		if (mutation.op === "set") container.thinkingLevel = mutation.value;
		else {
			delete container.thinkingLevel;
			delete container.thinking_level;
		}
		return;
	}
	if (mutation.op === "set") container[last] = mutation.value;
	else delete container[last];
}

/** Canonicalize the persisted spelling of aliased keys before writing. */
export function canonicalizeAliases(layer: Record<string, unknown>): void {
	if (layer.thinkingLevel !== undefined) {
		layer.thinking_level = layer.thinkingLevel;
		delete layer.thinkingLevel;
	}
}

export function pruneEmptyObjects(value: unknown): void {
	for (const key of Object.keys(value as Record<string, unknown>)) {
		const child = (value as Record<string, unknown>)[key];
		if (child && typeof child === "object" && !Array.isArray(child)) {
			pruneEmptyObjects(child);
			if (Object.keys(child as Record<string, unknown>).length === 0) delete (value as Record<string, unknown>)[key];
		}
	}
}

/**
 * Apply a scoped mutation under the target's path lock and return a fresh
 * snapshot. Refuses to overwrite an invalid layer; writes atomically;
 * invalidates only the affected cache entry.
 */
export function mutateSettingsLayer(input: MutateSettingsInput): SettingsSnapshot {
	const env = input.env ?? process.env;
	const target = input.scope === "global"
		? goalGlobalSettingsPath(env)
		: goalSettingsPath(input.cwd, env);
	const lock = acquirePathLock(`${target}.lock`);

	try {
		const current = readSettingsLayerFresh(target, input.scope);
		if (current.status === "invalid") {
			throw new SettingsMutationError(
				`Refusing to overwrite invalid ${input.scope} settings at ${target}`,
				current.diagnostics,
			);
		}

		const next = structuredClone(current.layer) as Record<string, unknown>;
		applyPathMutation(next as unknown as GoalSettingsLayer, input.mutation);
		pruneEmptyObjects(next);
		canonicalizeAliases(next);

		const reparsed = parseSettingsLayer(JSON.parse(JSON.stringify(next)), input.scope, target);
		if (reparsed.diagnostics.some((d) => d.code === "invalid_value" || d.code === "invalid_nested_key")) {
			throw new SettingsMutationError(`Mutation produced invalid ${input.scope} settings`, reparsed.diagnostics);
		}
		input.validate?.(reparsed.layer, current.layer);

		atomicWriteJson(target, next, { defaultMode: 0o600 });
		invalidateSettingsCachePath(target);
		return loadSettingsSnapshot(input.cwd, env);
	} finally {
		lock.release();
	}
}

// ── legacy whole-file save (routed through the locked mutation path) ────────

/**
 * Save settings to the PROJECT file. Kept for compatibility; internally uses
 * the conflict-safe locked mutation path (replace semantics via unset+set is
 * not needed here: the whole-object replace happens under the same lock with
 * a fresh re-read, so no cached stale object is ever written).
 */
export function saveGoalSettingsFileConfig(cwd: string, settings: GoalSettings): GoalSettings {
	const target = goalSettingsPath(cwd);
	const lock = acquirePathLock(`${target}.lock`);
	try {
		// Fresh re-read under the lock: never persist a cached whole object.
		const current = readSettingsLayerFresh(target, "project");
		if (current.status === "invalid") {
			throw new SettingsMutationError(`Refusing to overwrite invalid project settings at ${target}`, current.diagnostics);
		}
		const clean = buildPersistedLayer(settings);
		atomicWriteJson(target, clean, { defaultMode: 0o600 });
		invalidateSettingsCachePath(target);
		// Return the normalized runtime shape (thinkingLevel), not the
		// canonical persisted key (thinking_level).
		const returned = { ...clean };
		if (typeof returned.thinking_level === "string") {
			returned.thinkingLevel = returned.thinking_level as ThinkingLevel;
			delete returned.thinking_level;
		}
		return returned as unknown as GoalSettings;
	} finally {
		lock.release();
	}
}

/** Canonical persisted form of a resolved/sparse settings object. */
export function buildPersistedLayer(settings: GoalSettings): Record<string, unknown> {
	const persisted: Record<string, unknown> = {};
	if (settings.provider) persisted.provider = settings.provider;
	if (settings.model) persisted.model = settings.model;
	if (settings.thinkingLevel) persisted.thinking_level = settings.thinkingLevel;
	if (settings.disabled !== undefined) persisted.disabled = settings.disabled;
	if (settings.disableTasks !== undefined) persisted.disableTasks = settings.disableTasks;
	if (settings.disableContracts !== undefined) persisted.disableContracts = settings.disableContracts;
	if (settings.subtaskDepth !== undefined) persisted.subtaskDepth = settings.subtaskDepth;
	if (settings.autoSelectSingleGoal !== undefined) persisted.autoSelectSingleGoal = settings.autoSelectSingleGoal;
	if (settings.auditorProjectResources !== undefined) persisted.auditorProjectResources = settings.auditorProjectResources;
	if (settings.hideUnfocusedBanner !== undefined) persisted.hideUnfocusedBanner = settings.hideUnfocusedBanner;
	if (settings.showAutonomousRuns !== undefined) persisted.showAutonomousRuns = settings.showAutonomousRuns;
	if (settings.showContextUsage !== undefined) persisted.showContextUsage = settings.showContextUsage;
	if (settings.goalsRoot !== undefined) persisted.goalsRoot = settings.goalsRoot;
	if (settings.hideUnfocusedPrompt !== undefined) persisted.hideUnfocusedPrompt = settings.hideUnfocusedPrompt;
	if ((settings as { networkRecovery?: ResolvedGoalNetworkRecoverySettings }).networkRecovery) {
		const nr = (settings as { networkRecovery?: ResolvedGoalNetworkRecoverySettings }).networkRecovery!;
		const o: Record<string, unknown> = {};
		if (nr.maxAttempts !== undefined) o.maxAttempts = nr.maxAttempts;
		if (nr.maxDelayMs !== undefined) o.maxDelayMs = nr.maxDelayMs;
		if (Object.keys(o).length > 0) persisted.networkRecovery = o;
	}
	if ((settings as { oracle?: ResolvedGoalOracleSettings }).oracle) {
		const o: Record<string, unknown> = {};
		const so = (settings as { oracle?: ResolvedGoalOracleSettings }).oracle!;
		if (so.enabled !== undefined) o.enabled = so.enabled;
		if (so.provider !== undefined) o.provider = so.provider;
		if (so.model !== undefined) o.model = so.model;
		if (so.thinkingLevel !== undefined) o.thinking_level = so.thinkingLevel;
		if (so.projectResources !== undefined) o.projectResources = so.projectResources;
		if (so.maxFailedAttemptsPerBlocker !== undefined) o.maxFailedAttemptsPerBlocker = so.maxFailedAttemptsPerBlocker;
		if (Object.keys(o).length > 0) persisted.oracle = o;
	}
	if (settings.idleContinuationBackoff !== undefined) persisted.idleContinuationBackoff = settings.idleContinuationBackoff;
	if (settings.strictExecutionContract !== undefined) persisted.strictExecutionContract = settings.strictExecutionContract;
	if (settings.maxAutonomousRuns !== undefined) persisted.maxAutonomousRuns = settings.maxAutonomousRuns;
	if (settings.stallTimeoutMinutes !== undefined) persisted.stallTimeoutMinutes = settings.stallTimeoutMinutes;
	if (settings.objectiveMaxChars !== undefined) persisted.objectiveMaxChars = settings.objectiveMaxChars;
	if (settings.keybindings) persisted.keybindings = structuredClone(settings.keybindings);
	if (settings.commands) persisted.commands = structuredClone(settings.commands);
	if (settings.pauseOrder) persisted.pauseOrder = settings.pauseOrder;
	return persisted;
}
