import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import { resolveAgyBinary, runAgySubcommand } from '../antigravity/acp/index.ts';
import { redactSecrets } from '../antigravity/utils/index.ts';
import { MissingCredentialError } from "./core.ts";
import type { ProviderCfg } from "./core.ts";
import { labeledWindow, joinParts } from "./bars.ts";

/** Parse `agy usage` rows: pool, label, percent remaining, reset time (tab-separated). */
export function parseAgyUsage(stdout: string): { windows: Record<string, number>; resets: Record<string, number> } {
	const windows: Record<string, number> = {};
	const resets: Record<string, number> = {};
	for (const line of stdout.split("\n")) {
		const [pool, label, remaining, reset] = line.split("\t").map((part) => part.trim());
		const percent = /^(\d+(?:\.\d+)?)%$/.exec(remaining ?? "")?.[1];
		const window = /week/i.test(label ?? "") ? "weekly" : /five|5/i.test(label ?? "") ? "5h" : undefined;
		if (!pool || !window || percent === undefined) continue;
		const key = `${/gemini/i.test(pool) ? "gemini" : "3p"}-${window}`;
		windows[key] = Math.round(100 - Math.min(100, Number(percent)));
		const at = Date.parse(reset ?? "");
		if (Number.isFinite(at)) resets[key] = at;
	}
	return { windows, resets };
}

export const antigravityCfg: ProviderCfg = {
	id: ANTIGRAVITY_POOL_ID,
	sharedCache: false,
	async fetchUsage(signal?: AbortSignal) {
		const binary = resolveAgyBinary();
		if (!binary) throw new MissingCredentialError("the agy CLI is not installed");
		const { stdout, stderr, code } = await runAgySubcommand(["usage"], { binary, signal });
		if (code !== 0) {
			throw new Error(redactSecrets((stderr || stdout).trim()).slice(0, 300) || `agy usage exited with code ${code}`);
		}
		const usage = parseAgyUsage(stdout);
		if (Object.keys(usage.windows).length === 0) throw new Error("agy usage returned no quota data; run agy login");
		return usage;
	},
	render(data, theme, modelId, style = "bars") {
		const w = data.windows;
		const isClaude = modelId ? /claude/i.test(modelId) : false;
		const isGpt = modelId ? /gpt/i.test(modelId) : false;
		const is3p = isClaude || isGpt || (modelId ? /3p/i.test(modelId) : false);

		let bucketKeys: Array<[string, string]>;

		if (is3p) {
			bucketKeys = [
				["3p-5h", "5h"],
				["3p-weekly", "W"],
			];
		} else {
			bucketKeys = [
				["gemini-5h", "5h"],
				["gemini-weekly", "W"],
			];
		}

		const hasSelectedData = bucketKeys.some(([k]) => typeof w[k] === "number");
		if (!hasSelectedData) {
			// Model's pool is unknown — show every bucket with disambiguating labels.
			bucketKeys = [
				["gemini-5h", "G-5h"],
				["gemini-weekly", "G-W"],
				["3p-5h", "3P-5h"],
				["3p-weekly", "3P-W"],
			];
		}

		const parts: string[] = [];
		for (const [k, label] of bucketKeys) {
			const val = w[k];
			if (typeof val === "number") {
				parts.push(labeledWindow(label, val, data.resets, k, theme, style));
			}
		}

		if (parts.length === 0) return "";
		return joinParts(parts, theme);
	},
};
