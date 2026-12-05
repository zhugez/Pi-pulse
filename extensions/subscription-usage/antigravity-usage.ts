import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import {
	asRecord,
} from "./data.ts";
import { MissingCredentialError, readAntigravityCredential } from "./core.ts";
import type { ProviderCfg } from "./core.ts";
import { labeledWindow, joinParts } from "./bars.ts";
import { anySignal, usageHttpError } from "./providers-core.ts";
import { RETRYABLE_ANTIGRAVITY_STATUSES, antigravityEndpointCandidates, resetCachedAntigravityToken, cachedAntigravityTiers, TIER_CACHE_TTL_MS, refreshAntigravityToken } from "./antigravity-token.ts";

export const antigravityCfg: ProviderCfg = {
	id: ANTIGRAVITY_POOL_ID,
	sharedCache: false,
	async fetchUsage(signal?: AbortSignal) {
		let refreshToken: string | undefined;
		const endpoints = antigravityEndpointCandidates();
		const baseHeaders: Record<string, string> = {
			"Content-Type": "application/json",
			Accept: "application/json",
			// The legacy IDE UA ("antigravity/1.15.8 windows/amd64") gets a quota
			// summary with only the 3p-* (Claude/GPT) buckets; the CLI UA also
			// receives the gemini-5h / gemini-weekly buckets.
			"User-Agent":
				process.env.ANTIGRAVITY_USER_AGENT ||
				"antigravity/cli/1.4.2 (aidev_client; os_type=linux; arch=amd64; cl=1001591392; auth_method=consumer)",
			"X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
			"Client-Metadata": JSON.stringify({
				ideType: "ANTIGRAVITY",
				platform: "PLATFORM_UNSPECIFIED",
				pluginType: "GEMINI",
			}),
		};

		async function queryQuota(
			token: string,
		): Promise<{ response: Response; endpoint: string }> {
			let lastError: unknown;
			for (const endpoint of endpoints) {
				try {
					const response = await fetch(
						`${endpoint}/v1internal:retrieveUserQuotaSummary`,
						{
							method: "POST",
							headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
							body: JSON.stringify({}),
							signal: anySignal(signal, AbortSignal.timeout(10_000)),
						},
					);
					if (response.ok || !RETRYABLE_ANTIGRAVITY_STATUSES.has(response.status)) {
						return { response, endpoint };
					}
					lastError = await usageHttpError(response, ANTIGRAVITY_POOL_ID, [token, refreshToken ?? ""]);
				} catch (error) {
					lastError = error;
				}
			}
			throw lastError instanceof Error
				? lastError
				: new Error("all Antigravity quota endpoints failed");
		}

		async function queryPlan(token: string, endpoint: string): Promise<string | undefined> {
			const cached = cachedAntigravityTiers.get(token);
			if (cached && Date.now() - cached.cachedAt < TIER_CACHE_TTL_MS) return cached.plan;
			try {
				const response = await fetch(`${endpoint}/v1internal:loadCodeAssist`, {
					method: "POST",
					headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
					body: JSON.stringify({ metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" } }),
					signal: anySignal(signal, AbortSignal.timeout(10_000)),
				});
				if (!response.ok) {
					await response.body?.cancel().catch(() => undefined);
					return undefined;
				}
				const data = await response.json() as { paidTier?: { name?: string }; currentTier?: { name?: string } };
				const name = data.paidTier?.name || data.currentTier?.name;
				const plan = name === "Antigravity" ? "Free" : name?.replace(/^Google AI\s*/i, "");
				if (plan) {
					for (const [key, entry] of cachedAntigravityTiers) {
						if (Date.now() - entry.cachedAt >= TIER_CACHE_TTL_MS) cachedAntigravityTiers.delete(key);
					}
					cachedAntigravityTiers.set(token, { plan, cachedAt: Date.now() });
				}
				return plan;
			} catch {
				return undefined; // Tier lookup must not hide valid quota data.
			}
		}

		function parseQuotaBuckets(quotaJson: unknown): { windows: Record<string, number>; resets: Record<string, number> } {
			const record = asRecord(quotaJson);
			const groups = Array.isArray(record?.groups) ? (record.groups as Array<Record<string, unknown>>) : [];
			const windows: Record<string, number> = {};
			const resets: Record<string, number> = {};
			for (const group of groups) {
				const buckets = Array.isArray(group?.buckets) ? (group.buckets as Array<Record<string, unknown>>) : [];
				for (const b of buckets) {
					const k = typeof b.bucketId === "string" ? b.bucketId : typeof b.window === "string" ? b.window : undefined;
					if (!k) continue;
					if (typeof b.remainingFraction === "number" && Number.isFinite(b.remainingFraction)) {
						windows[k] = Math.round((1 - Math.min(1, Math.max(0, b.remainingFraction))) * 100);
					}
					if (typeof b.resetTime === "string") {
						const r = Date.parse(b.resetTime);
						if (!Number.isNaN(r)) resets[k] = r;
					}
				}
			}
			return { windows, resets };
		}

		// Multi-account store support: query all linked accounts if multiple exist
		const agAccountsPath = path.join(getAgentDir(), "antigravity-accounts.json");
		let agAccountsFile: {
			activeAccountId?: string;
			accounts?: Record<string, { accountId?: string; email?: string; access?: string; refresh?: string; expires?: number; cooldownUntil?: number }>;
		} | undefined;
		try {
			if (fs.existsSync(agAccountsPath)) {
				agAccountsFile = JSON.parse(fs.readFileSync(agAccountsPath, "utf8"));
			}
		} catch {}

		if (agAccountsFile?.accounts && Object.keys(agAccountsFile.accounts).length > 1) {
			const activeId = agAccountsFile.activeAccountId;
			const accountEntries = Object.entries(agAccountsFile.accounts);
			const accountItems = (
				await Promise.all(
					accountEntries.map(async ([key, acc]) => {
						let tok = acc.access;
						if (!tok || (typeof acc.expires === "number" && Date.now() >= acc.expires - 60_000)) {
							if (acc.refresh) {
								try {
									tok = await refreshAntigravityToken(acc.refresh, signal);
								} catch {}
							}
						}
						if (!tok) return undefined;
						try {
							const qRes = await queryQuota(tok);
							if (!qRes.response.ok) return undefined;
							const quotaJson = await qRes.response.json();
							const { windows: accWindows, resets: accResets } = parseQuotaBuckets(quotaJson);
							if (Object.keys(accWindows).length === 0) return undefined;
							const isAct = acc.accountId === activeId || acc.email === activeId || key === activeId;
							const isCool = Boolean(acc.cooldownUntil && acc.cooldownUntil > Date.now());
							return {
								id: acc.email || acc.accountId || key,
								active: isAct,
								cooldown: isCool,
								plan: await queryPlan(tok, qRes.endpoint),
								windows: accWindows,
								resets: accResets,
							};
						} catch {
							return undefined;
						}
					}),
				)
			).filter((a): a is NonNullable<typeof a> => Boolean(a));

			if (accountItems.length > 0) {
				const primary = accountItems.find((a) => a.active) || accountItems[0];
				return {
					windows: primary.windows,
					plan: primary.plan,
					resets: primary.resets,
					accounts: accountItems,
				};
			}
		}

		// Single-account fallback flow
		const fromEnv =
			process.env.ANTIGRAVITY_TOKEN || process.env.ANTIGRAVITY_API_KEY;
		let access = fromEnv?.trim();
		let expires = 0;

		if (!access) {
			const cred = readAntigravityCredential();
			if (cred && cred.type === "oauth") {
				access = cred.access;
				refreshToken = cred.refresh;
				expires = typeof cred.expires === "number" ? cred.expires : 0;
			}
		}

		if (!access && !refreshToken)
			throw new MissingCredentialError("no OAuth token or API key for antigravity");

		if (
			refreshToken &&
			(!access || (expires > 0 && Date.now() >= expires - 60_000))
		) {
			try {
				access = await refreshAntigravityToken(refreshToken, signal);
			} catch (e) {
				if (!access) throw e;
			}
		}
		if (!access) throw new MissingCredentialError("antigravity access token is unavailable");

		let quotaResult = await queryQuota(access);
		if (quotaResult.response.status === 401 && refreshToken) {
			await quotaResult.response.body?.cancel().catch(() => undefined);
			resetCachedAntigravityToken();
			access = await refreshAntigravityToken(refreshToken, signal);
			quotaResult = await queryQuota(access);
		}
		const resQuota = quotaResult.response;
		const baseUrl = quotaResult.endpoint;

		if (!resQuota.ok) {
			throw await usageHttpError(resQuota, ANTIGRAVITY_POOL_ID, [access, refreshToken ?? ""]);
		}
		const quotaJson = await resQuota.json();
		const { windows, resets } = parseQuotaBuckets(quotaJson);

		if (Object.keys(windows).length === 0) throw new Error("no usage data");

		const plan = await queryPlan(access, baseUrl);

		return { windows, plan, resets };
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
