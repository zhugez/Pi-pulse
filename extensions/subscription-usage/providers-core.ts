import { asRecord, normalizePercent } from "./data.ts";
import { MissingCredentialError, readStoredCredential } from "./core.ts";
import type { ProviderCfg } from "./core.ts";
import { labeledWindow, joinParts, formatBalance } from "./bars.ts";
import { usesDeepSeekPeakPricing, deepSeekPeakTag } from "./timing.ts";
import { anySignal, usageHttpError } from "./usage-http.ts";
export { anySignal, usageHttpError };
export { codexWindowKey, parseCodexUsage, CODEX_WINDOW_LABELS, codexCfg, fetchCodexUsage } from "./providers-codex.ts";
export type { RateLimitWindowSnapshot, CodexUsageResponse } from "./providers-codex.ts";

/** OpenCode Go: rolling / weekly / monthly usage windows. */
export const OPENCODE_WINDOW_LABELS = {
	rolling: "R",
	weekly: "W",
	monthly: "M",
} as const;

export const opencodeCfg: ProviderCfg = {
	id: "opencode-go",
	async fetchUsage(signal?: AbortSignal) {
		const rawEnv = process.env.OPENCODE_API_KEY?.trim();
		const cred = rawEnv ? undefined : readStoredCredential("opencode-go");
		const key =
			(rawEnv && rawEnv.length > 0 ? rawEnv : undefined) ??
			(cred && cred.type === "api_key" ? cred.key : undefined);
		if (!key)
			throw new MissingCredentialError("no API key (OPENCODE_API_KEY or auth.json)");

		const res = await fetch("https://opencode.ai/zen/go/v1/usage", {
			headers: { Authorization: `Bearer ${key}` },
			signal: anySignal(signal, AbortSignal.timeout(10_000)),
		});
		if (!res.ok) throw await usageHttpError(res, "opencode-go", [key]);
		const json = (await res.json()) as {
			usage?: Record<
				string,
				{
					status?: string;
					percent?: number;
					usagePercent?: number;
					resetsAt?: string;
				}
			>;
		};
		const windows: Record<string, number> = {};
		const resets: Record<string, number> = {};
		for (const k of ["rolling", "weekly", "monthly"] as const) {
			const w = json.usage?.[k];
			if (!w) continue;
			// Real API reports `percent`; tolerate `usagePercent` on other
			// backend shapes.
			const p = normalizePercent(w.percent) ?? normalizePercent(w.usagePercent);
			if (p === undefined) continue;
			windows[k] = p;
			const r = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
			if (!Number.isNaN(r)) resets[k] = r;
		}
		if (Object.keys(windows).length === 0) throw new Error("no usage data");
		return { windows, resets };
	},
	render(data, theme, modelId, style = "bars") {
		const w = data.windows;
		const parts: string[] = [];
		for (const k of ["rolling", "weekly", "monthly"] as const) {
			const val = w[k];
			if (typeof val === "number") {
				parts.push(
					labeledWindow(
						OPENCODE_WINDOW_LABELS[k],
						val,
						data.resets,
						k,
						theme,
						style,
					),
				);
			}
		}
		if (parts.length === 0) return "";

		// DeepSeek pools flip on peak-hour windows; surface the local window
		// plus the countdown to the next flip.
		if (!usesDeepSeekPeakPricing("opencode-go", modelId)) return joinParts(parts, theme);
		return joinParts([deepSeekPeakTag(theme), ...parts], theme);
	},
};

/** DeepSeek API (pay-as-you-go): account balance plus peak/off-peak billing state. */
export const deepseekCfg: ProviderCfg = {
	id: "deepseek",
	async fetchUsage(signal?: AbortSignal) {
		const rawEnv = process.env.DEEPSEEK_API_KEY?.trim();
		const cred = rawEnv ? undefined : readStoredCredential("deepseek");
		const key =
			(rawEnv && rawEnv.length > 0 ? rawEnv : undefined) ??
			(cred && cred.type === "api_key" ? cred.key : undefined);
		if (!key)
			throw new MissingCredentialError("no API key (DEEPSEEK_API_KEY or auth.json)");

		const res = await fetch("https://api.deepseek.com/user/balance", {
			headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
			signal: anySignal(signal, AbortSignal.timeout(10_000)),
		});
		if (!res.ok) throw await usageHttpError(res, "deepseek", [key]);
		const json = (await res.json()) as {
			balance_infos?: Array<{ currency?: unknown; total_balance?: unknown }>;
		};

		// Prefer USD when the account holds several currencies.
		const balances = (json.balance_infos ?? []).flatMap((entry) => {
			const record = asRecord(entry);
			const currency =
				typeof record?.currency === "string"
					? record.currency.trim().toUpperCase()
					: "";
			const total = Number.parseFloat(String(record?.total_balance ?? ""));
			return currency && Number.isFinite(total) ? [{ currency, total }] : [];
		});
		const balance = balances.find((entry) => entry.currency === "USD") ?? balances[0];
		if (!balance) throw new Error("no balance data");
		return { windows: {}, balance };
	},
	render(data, theme) {
		const parts = [deepSeekPeakTag(theme)];
		if (data.balance) parts.push(formatBalance(data.balance));
		return joinParts(parts, theme);
	},
};

