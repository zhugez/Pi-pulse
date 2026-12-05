import { isKittyProtocolActive } from "@earendil-works/pi-tui";
import type { KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { GOAL_KEY_ACTIONS, bindingKeys, commandProblems, keybindingProblems, resolveGoalControls, sameGoalKey, type GoalKeybinding } from "../../goal-controls.ts";
import { formatGoalKeybinding, invalidateGoalSettingsCache, loadSettingsSnapshot, type MutateSettingsInput, type SettingsMutation, type SettingsScope } from "../../goal-settings.ts";
import type { Row } from "./control-rows.ts";

/** Settings-layer validator that rejects only problems introduced by `mutation`. */
export function controlsMutationValidator(scope: SettingsScope, cwd: string, mutation: SettingsMutation): NonNullable<MutateSettingsInput["validate"]> {
	return (next, current) => {
		// Another session may have edited a different leaf since this screen opened.
		invalidateGoalSettingsCache();
		const snapshot = loadSettingsSnapshot(cwd);
		const global = scope === "global" ? current : snapshot.global.layer;
		const project = scope === "project" ? current : snapshot.project.layer;
		const nextGlobal = scope === "global" ? next : global;
		const nextProject = scope === "project" ? next : project;
		const before = [resolveGoalControls(global), resolveGoalControls(global, project)];
		const after = [resolveGoalControls(nextGlobal), resolveGoalControls(nextGlobal, nextProject)];
		const edited = GOAL_KEY_ACTIONS.find(action => action.path.join(".") === mutation.path.join("."));
		const problems = (values: typeof before) => values.flatMap(value => mutation.path[0] === "commands" ? commandProblems(value.commands) : keybindingProblems(value, edited, isKittyProtocolActive()));
		const existing = new Set(problems(before));
		const introduced = problems(after).find(problem => !existing.has(problem));
		if (introduced) throw new Error(introduced);
	};
}

/** Pi (non-goal) bindings that would compete with the keys chosen for `row`. */
export function piKeyConflictProblems(keymap: KeybindingsManager, row: Row, value: unknown): string[] {
	const problems: string[] = [];
	// Goal-to-goal conflicts are checked against fresh layers under the write lock.
	const keys = bindingKeys(value as GoalKeybinding);
	try {
		const bindings = keymap.getResolvedBindings();
		// Modal/tree-only bindings never compete with the main goal controls.
		const main = Object.entries(bindings).filter(([id]) => /^(app\.(interrupt$|clear$|exit$|suspend$|thinking\.(cycle|toggle)$|model\.|tools\.|message\.|clipboard\.|editor\.|session\.(new|tree|fork|resume)$)|tui\.(editor|input)\.)/.test(id));
		for (const key of keys) {
			if (key === "escape" && (row.path[1] === "pause" || row.path[1] === "interruptAudit" || row.path[2] === "collapse")) continue;
			const conflict = main.find(([, binding]) => bindingKeys(binding).some(bound => sameGoalKey(bound, key, isKittyProtocolActive())));
			if (conflict && row.action?.context !== "expanded" && row.action?.context !== "audit" && row.action?.context !== "dialog") problems.push(`${formatGoalKeybinding(key)} is used by Pi (${conflict[0]}). Choose a free key or change it in Pi's keybindings.json.`);
		}
	} catch { /* Embeddings may omit keymap inspection. */ }
	return problems;
}
