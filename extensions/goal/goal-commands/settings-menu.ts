import { showGoalControls } from "../widgets/goal-controls-dialog.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { goalSettingsPath, goalGlobalSettingsPath, loadGoalSettings, loadSettingsSnapshot, mutateSettingsLayer, envOverrideFor, type GoalSettings, type SettingsMutation, type SettingsScope } from "../goal-settings.ts";
import { AUDITOR_THINKING_LEVELS, buildAuditorModelChoices, configuredAuditorModelKey, filterAuditorModelChoices, parseManualAuditorModel, thinkingLevelChoices, type AuditorChoice } from "../auditor-selector.ts";
import type { GoalCore } from "../goal-state.ts";

/**
 * One declarative row table for the settings menu (follow-up Stage 1).
 * Rendering and dispatch both derive from SETTING_ROWS so the displayed
 * fields and the selectable fields can never drift apart. Rows are grouped
 * into sections (Goal behavior / Task tracking / Completion auditor). All
 * eight persisted fields are present and operable.
 */
type SettingRow = {
	key: keyof GoalSettings | string;
	label: string;
	section: "Goal behavior" | "Task tracking" | "Completion auditor" | "Blocker Oracle" | "Advanced execution";
	kind: "boolean" | "modelSelector" | "thinking" | "positiveInteger";
	/** Settings path for the mutation (defaults to [key]). */
	path?: string[];
	help?: string;
};

const SETTING_ROWS: readonly SettingRow[] = [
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

function settingsValue(config: GoalSettings, key: keyof GoalSettings | string): string {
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

export async function handleSettingsMenu(core: GoalCore, ctx: ExtensionContext): Promise<void> {
	if (!ctx.hasUI) {
		// Headless: read-only report of both layer paths.
		ctx.ui.notify(
			`Settings — project file: ${goalSettingsPath(ctx.cwd)}\nGlobal file: ${goalGlobalSettingsPath()}`,
			"info",
		);
		return;
	}

	/**
	 * After any mutation: reinstall the fixed three/five tool profile when
	 * the effective disableTasks value changed since the last install, and
	 * refresh the UI. This is the central settings side-effect hook — no
	 * ad hoc per-row refresh code.
	 */
	const applyEffectiveSettings = (): void => {
		const tasksEnabledNow = !loadGoalSettings(ctx.cwd).disableTasks;
		if (tasksEnabledNow !== core.tasksEnabled) {
			core.installGoalToolProfile(tasksEnabledNow);
		}
		// PR #29: settings changes must be visible immediately — the banner
		// hide/restore happens through this coalesced UI refresh.
		core.updateUI(ctx);
	};

	const applyMutation = (scope: SettingsScope, mutation: SettingsMutation): boolean => {
		try {
			mutateSettingsLayer({ scope, cwd: ctx.cwd, mutation });
			applyEffectiveSettings();
			if (mutation.path[0] === "idleContinuationBackoff") core.scheduler.refreshSettings(ctx);
			return true;
		} catch (err) {
			ctx.ui.notify(`Settings change failed: ${err instanceof Error ? err.message : String(err)}`, "warning");
			return false;
		}
	};

	const scopePath = (scope: SettingsScope): string =>
		scope === "global" ? goalGlobalSettingsPath() : goalSettingsPath(ctx.cwd);

	core.enterGoalModal();
	try {
		let scope: SettingsScope = "project";
		while (true) {
			const snapshot = loadSettingsSnapshot(ctx.cwd);
			const localLayer = snapshot[scope].layer as Record<string, unknown>;
			const options: string[] = [];
			options.push(`─── Editing: ${scope} (${scopePath(scope)}) ───`);
			options.push(`Scope: ${scope} (select to switch)`);
			options.push("Controls: commands, keys and pause order…");
			let lastSection: string | null = null;
			const pathOf = (row: SettingRow): string[] => row.path ?? [String(row.key)];
			const valueAtPath = (obj: unknown, path: string[]): unknown => {
				let cursor: unknown = obj;
				for (const segment of path) {
					if (!cursor || typeof cursor !== "object") return undefined;
					cursor = (cursor as Record<string, unknown>)[segment];
				}
				return cursor;
			};
			for (const row of SETTING_ROWS) {
				if (row.section !== lastSection) {
					options.push(`─── ${row.section} ───`);
					lastSection = row.section;
				}
				const envVar = typeof row.key === "string" ? envOverrideFor(row.key as keyof GoalSettings) : null;
				if (envVar) {
					options.push(`  ${row.label}: ${settingsValue(snapshot.value, row.key)} (environment; read-only)`);
					continue;
				}
				const rowPath = pathOf(row);
				const provenance = snapshot.provenance.get(rowPath.join("."));
				let source: string;
				if (provenance?.source === "global") source = scope === "project" ? "(inherited from global)" : "(global override)";
				else if (provenance?.source === "project") source = scope === "project" ? "(project override)" : "(project; edit via project scope)";
				else source = "(default)";
				const hasLocalOverride = valueAtPath(localLayer, rowPath) !== undefined;
				if (hasLocalOverride && provenance?.source === scope) source = `(${scope} override)`;
				// Nested rows render their leaf value directly.
				const displayValue = row.path
					? String(valueAtPath(snapshot.value, rowPath) ?? "(default)")
					: settingsValue(snapshot.value, row.key);
				options.push(`  ${row.label}: ${displayValue} ${source}`);
			}
			options.push("Done");
			const selected = await ctx.ui.select("Goal settings", options);
			if (!selected || selected === "Done") break;
			if (selected.startsWith("Controls:")) { if (await showGoalControls(core, ctx, scope)) return; continue; }
			if (selected.startsWith("───")) continue; // headers are not rows
			const trimmed = selected.trim();
			if (trimmed.startsWith("Scope:")) {
				scope = scope === "project" ? "global" : "project";
				continue;
			}
			const colon = trimmed.indexOf(":");
			if (colon === -1) continue;
			const label = trimmed.slice(0, colon).trim();
			const row = SETTING_ROWS.find((r) => r.label === label);
			if (!row) continue;
			const envVarForRow2 = envOverrideFor(row.key as keyof GoalSettings);
			if (envVarForRow2) {
				ctx.ui.notify(`${row.label} is read-only: overridden by the ${envVarForRow2} env var.`, "warning");
				continue;
			}
			// Per-row settings path (flat keys default to [key]; nested Blocker
			// Oracle rows carry explicit paths).
			const rowPath = row.path ?? [String(row.key)];
			const pathKeyStr = rowPath.join(".");
			const localValueAtPath = (() => {
				let cursor: unknown = localLayer;
				for (const segment of rowPath) {
					if (!cursor || typeof cursor !== "object") return undefined;
					cursor = (cursor as Record<string, unknown>)[segment];
				}
				return cursor;
			})();

			const inheritLabel = scope === "project" ? "Use inherited value" : "Use default (delete global override)";
			const hasLocalOverride = localValueAtPath !== undefined;

			if (row.kind === "boolean") {
				const effective = snapshot.provenance.get(pathKeyStr)?.value === true;
				const actions = [
					`Set ${scope} override to true`,
					`Set ${scope} override to false`,
				];
				if (hasLocalOverride) actions.push(inheritLabel);
				actions.push("Cancel");
				const action = await ctx.ui.select(`${row.label} (${scope})${row.help ? `\n${row.help}` : ""}`, actions);
				if (!action || action === "Cancel") continue;
				if (action === inheritLabel) {
					applyMutation(scope, { op: "unset", path: rowPath });
					continue;
				}
				const value = action.endsWith("true");
				if (value !== effective || !hasLocalOverride) {
					applyMutation(scope, { op: "set", path: rowPath, value });
				}
				continue;
			}

			if (row.kind === "positiveInteger") {
				const min = row.path ? 1 : ((row.key === "stallTimeoutMinutes" || row.key === "objectiveMaxChars" || row.key === "maxAutonomousRuns") ? 0 : 1);
				const actions = [`Set ${scope} override...`];
				if (hasLocalOverride) actions.push(inheritLabel);
				actions.push("Cancel");
				const action = await ctx.ui.select(`${row.label} (${scope})${row.help ? `\n${row.help}` : ""}`, actions);
				if (!action || action === "Cancel") continue;
				if (action === inheritLabel) {
					applyMutation(scope, { op: "unset", path: rowPath });
					continue;
				}
				const input = await ctx.ui.input(`Set ${row.label}`, String(snapshot.provenance.get(pathKeyStr)?.value ?? min));
				if (input === undefined) continue;
				// Full-string decimal validation: rejects 1.5, 1x, negatives,
				// infinity, and unsafe integers alike.
				const value = input.trim();
				if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
					ctx.ui.notify(`${row.label} must be an integer >= ${min} (e.g. ${min}, ${min + 1}, ${min + 2})`, "warning");
					continue;
				}
				// Oracle attempt cap is bounded at 3 by the settings parser.
				if (row.path?.[0] === "oracle" && Number(value) > 3) {
					ctx.ui.notify(`${row.label} must be an integer between 1 and 3`, "warning");
					continue;
				}
				applyMutation(scope, { op: "set", path: rowPath, value: Number(value) });
				continue;
			}

			if (row.kind === "thinking") {
				const currentValue = settingsValue(snapshot.value, row.key);
				const levels = thinkingLevelChoices(currentValue === "(default)" ? undefined : currentValue);
				const picked = await ctx.ui.select(`Set ${row.label} (${scope})`, levels);
				if (!picked) continue;
				const choice = picked.trim().replace(/^\u2713\s+/, "");
				if (choice === "(default)") {
					if (hasLocalOverride) applyMutation(scope, { op: "unset", path: rowPath });
					continue;
				}
				if (!(AUDITOR_THINKING_LEVELS as readonly string[]).includes(choice)) {
					ctx.ui.notify(`thinking_level must be one of: ${AUDITOR_THINKING_LEVELS.join(", ")} (or "(default)")`, "warning");
					continue;
				}
				applyMutation(scope, { op: "set", path: rowPath, value: choice });
				continue;
			}

			// modelSelector rows (provider, model): searchable model picker with
			// explicit inherit/default handling. Auditor rows apply provider+model
			// at the flat paths; the Oracle row writes oracle.provider/oracle.model.
			const oraclePair = row.path?.[0] === "oracle";
			const pairPrefix = oraclePair ? ["oracle"] : [];
			const configuredBase = oraclePair
				? [snapshot.value.oracle?.provider, snapshot.value.oracle?.model].filter(Boolean).join("/")
				: configuredAuditorModelKey(snapshot.value as GoalSettings);
			const configured = configuredBase || undefined;
			const session = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
			const choices = buildAuditorModelChoices(ctx.modelRegistry.getAvailable(), configured, session);
			const filter = await ctx.ui.input("Filter auditor models (provider/id/name; blank = all)", "");
			if (filter === undefined) continue;
			const filtered = filterAuditorModelChoices(choices, filter);
			const picked = await ctx.ui.select("Select auditor model", filtered.map((choice: AuditorChoice) => choice.label));
			if (!picked) continue;
			const choice = filtered.find((candidate: AuditorChoice) => candidate.label === picked);
			if (!choice) continue;
			if (choice.kind === "default") {
				for (const key of ["provider", "model"] as const) {
					if (localLayer[key] !== undefined) applyMutation(scope, { op: "unset", path: [...pairPrefix, key] });
				}
				continue;
			}
			let providerValue: string;
			let modelValue: string;
			if (choice.kind === "manual") {
				const input = await ctx.ui.input("Set auditor provider/model", configured ?? "provider/model");
				if (input === undefined) continue;
				const parsed = parseManualAuditorModel(input);
				if ("error" in parsed) {
					ctx.ui.notify(parsed.error, "warning");
					continue;
				}
				providerValue = parsed.provider;
				modelValue = parsed.model;
			} else {
				providerValue = choice.provider;
				modelValue = choice.model;
			}
			if (applyMutation(scope, { op: "set", path: [...pairPrefix, "provider"], value: providerValue })) {
				applyMutation(scope, { op: "set", path: [...pairPrefix, "model"], value: modelValue });
			}
		}
	} finally {
		core.exitGoalModal();
	}
}
