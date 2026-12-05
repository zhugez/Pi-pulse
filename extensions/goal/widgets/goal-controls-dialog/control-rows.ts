import { GOAL_COMMANDS, GOAL_KEY_ACTIONS, commandPaths, type GoalKeyAction } from "../../goal-controls.ts";
import type { GoalSettings } from "../../goal-settings.ts";

export type Tab = "Commands" | "Keys" | "Pausing";
export type Row = { label: string; path: string[]; help: string; kind: "commands" | "keys" | "order" | "reset"; defaults: unknown; action?: GoalKeyAction };
export const TABS: Tab[] = ["Commands", "Keys", "Pausing"];
export const rowsFor = (tab: Tab): Row[] => tab === "Commands"
	? GOAL_COMMANDS.map(([id, label, help]) => ({ label, path: ["commands", id], help, kind: "commands", defaults: [id] }))
	: tab === "Keys"
		? GOAL_KEY_ACTIONS.map(action => ({ label: action.path[1] === "commands" ? `Command: ${action.label}` : action.label, path: action.path, help: action.help, kind: "keys", defaults: action.defaults, action }))
		: [{ label: "Pause order", path: ["pauseOrder"], help: "Choose what happens on the first and second press of the pause key.", kind: "order", defaults: "together" }];

export function commandControlsFingerprint(commands: GoalSettings["commands"]): string {
	return JSON.stringify(GOAL_COMMANDS.map(([id]) => [id, commandPaths(commands, id)]));
}
