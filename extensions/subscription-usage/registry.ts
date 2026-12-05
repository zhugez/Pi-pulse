import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import {
	asRecord,
} from "./data.ts";
import { MissingCredentialError, usageDiskCache } from "./core.ts";
import type { UsageStyle, ProviderCfg, RefreshOutcome, RefreshResult } from "./core.ts";
import { labeledWindow, joinParts } from "./bars.ts";
import { usageHttpError, opencodeCfg, deepseekCfg, codexCfg } from "./providers-core.ts";
import { hmsCfg, xingchiapiCfg, codexPoolCfg } from "./providers-proxy.ts";
import { antigravityCfg } from "./antigravity-usage.ts";

/** Claude Code CLI: rate limit windows (5h, 7d/weekly) captured from CLI execution. */
export const claudeCliCfg: ProviderCfg = {
	id: "claude-cli",
	async fetchUsage(signal) {
		let plan: string | undefined;
		let token: string | undefined;
		try {
			const credPath = path.join(os.homedir(), ".claude", ".credentials.json");
			const oauth = JSON.parse(await fs.promises.readFile(credPath, "utf8"))?.claudeAiOauth;
			if (oauth?.subscriptionType) plan = String(oauth.subscriptionType);
			// The CLI owns refresh; an expired token just falls back to the cache.
			if (typeof oauth?.accessToken === "string" && !(oauth.expiresAt < Date.now())) {
				token = oauth.accessToken;
			}
		} catch {
			// credentials not on disk or unreadable
		}

		// Same endpoint Claude Code's own /usage reads; utilization is 0-100.
		if (token) {
			const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
				headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
				signal,
			});
			if (!res.ok) throw await usageHttpError(res, "claude-cli", [token]);
			const json = asRecord(await res.json());
			const windows: Record<string, number> = {};
			const resets: Record<string, number> = {};
			for (const [src, key] of [
				["five_hour", "5h"],
				["seven_day", "7d"],
				["seven_day_opus", "opus"],
				["seven_day_sonnet", "sonnet"],
			] as const) {
				const win = asRecord(json?.[src]);
				if (typeof win?.utilization !== "number") continue;
				windows[key] = Math.round(win.utilization);
				const at = typeof win.resets_at === "string" ? Date.parse(win.resets_at) : NaN;
				if (Number.isFinite(at)) resets[key] = at;
			}
			return { windows, resets, plan };
		}

		const cached = (await usageDiskCache().read())["claude-cli"]?.data;
		if (cached && Object.keys(cached.windows || {}).length > 0) {
			return {
				...cached,
				plan: plan ?? cached.plan,
			};
		}

		if (plan) {
			return {
				windows: {},
				plan,
			};
		}

		throw new MissingCredentialError("no Claude Code credentials in ~/.claude/.credentials.json");
	},
	render(data, theme, _modelId, style: UsageStyle = "bars") {
		const w = data.windows;
		if (!w || Object.keys(w).length === 0) return "";
		const parts: string[] = [];
		for (const [k, label] of [
			["5h", "5h"],
			["7d", "7d"],
			["opus", "opus"],
			["sonnet", "sonnet"],
		] as const) {
			const val = w[k];
			if (typeof val === "number") {
				parts.push(labeledWindow(label, val, data.resets, k, theme, style));
			}
		}
		if (parts.length === 0) return "";
		return joinParts(parts, theme);
	},
};

/**
 * Every usage provider this extension can query, in display order. `/usage
 * refresh` fans out over this list unless a narrower target is given.
 */
export const usageProviderCfgs: readonly ProviderCfg[] = [
	opencodeCfg,
	codexCfg,
	codexPoolCfg,
	antigravityCfg,
	claudeCliCfg,
	deepseekCfg,
	hmsCfg,
	xingchiapiCfg,
];

/** Unambiguous short names accepted as `/usage refresh <target>` aliases. */
export const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
	opencode: "opencode-go",
	"opencode-zen": "opencode-go",
	zen: "opencode-go",
	codex: "openai-codex",
	openai: "openai-codex",
	google: ANTIGRAVITY_POOL_ID,
	claude: "claude-cli",
	"claude-cli": "claude-cli",
	deepseek: "deepseek",
	xingchiapi: "xingchiapi",
};

/**
 * Resolve a `/usage refresh` target. Empty/`active` means the current provider,
 * `all` explicitly selects every configured usage provider, and anything
 * else must match a provider id or one of its aliases. Returns `undefined` for
 * an unknown target so the caller can warn without issuing a request.
 */
export function resolveRefreshTargets(
	arg: string,
	cfgs: readonly ProviderCfg[],
	activeProviderId?: string,
): ProviderCfg[] | undefined {
	const target = arg.trim().toLowerCase();
	if (target === "all") return [...cfgs];
	if (!target || target === "active") {
		const active = activeProviderId
			? cfgs.find((c) => c.id.toLowerCase() === activeProviderId.toLowerCase())
			: undefined;
		return active ? [active] : undefined;
	}
	const exact = cfgs.find((c) => c.id.toLowerCase() === target);
	if (exact) return [exact];
	const aliased = PROVIDER_ALIASES[target];
	if (!aliased) return undefined;
	const match = cfgs.find((c) => c.id === aliased);
	return match ? [match] : undefined;
}

/** Human-readable summary of a `/usage refresh` fan-out. */
export function formatRefreshNotice(results: readonly RefreshResult[]): string {
	if (results.length === 0) return "No usage providers to refresh";
	if (results.length === 1) {
		const { id, outcome, error } = results[0];
		switch (outcome) {
			case "fetched":
				return `Usage refreshed for ${id}`;
			case "cached":
				return `Usage refresh finished from cache for ${id}`;
			case "skipped":
				return `Usage refresh skipped for ${id} (no credentials)`;
			default:
				return `Usage refresh failed for ${id}${error ? `: ${error}` : ""}`;
		}
	}
	const idsWith = (outcome: RefreshOutcome) =>
		results.filter((r) => r.outcome === outcome).map((r) => r.id);
	const fetched = idsWith("fetched");
	const cached = idsWith("cached");
	const skipped = idsWith("skipped");
	const failed = results.filter((r) => r.outcome === "failed")
		.map((r) => `${r.id}${r.error ? ` (${r.error})` : ""}`);
	const parts: string[] = [];
	if (fetched.length === results.length) {
		parts.push(`Usage refreshed for all ${results.length} providers (${fetched.join(", ")})`);
	} else if (fetched.length > 0) {
		parts.push(`Usage refreshed for ${fetched.join(", ")}`);
	} else {
		parts.push("No usage data refreshed");
	}
	if (cached.length > 0) parts.push(`from cache: ${cached.join(", ")}`);
	if (skipped.length > 0) parts.push(`no credentials: ${skipped.join(", ")}`);
	if (failed.length > 0) parts.push(`failed: ${failed.join(", ")}`);
	return parts.join(" · ");
}
