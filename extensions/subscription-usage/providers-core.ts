import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import {
	asRecord,
	normalizePercent,
	normalizeUsageData,
	type UsageData,
} from "./data.ts";
import { MissingCredentialError, readStoredCredential } from "./core.ts";
import type { ProviderCfg } from "./core.ts";
import { labeledWindow, joinParts, formatBalance } from "./bars.ts";
import { usesDeepSeekPeakPricing, deepSeekPeakTag } from "./timing.ts";

/** OpenCode Go: rolling / weekly / monthly usage windows. */
export const OPENCODE_WINDOW_LABELS = {
	rolling: "R",
	weekly: "W",
	monthly: "M",
} as const;

export function anySignal(a?: AbortSignal, b?: AbortSignal): AbortSignal {
	if (!a) return b ?? new AbortController().signal;
	if (!b) return a;
	return AbortSignal.any([a, b]);
}

/** Read only public error fields, never dump response bodies or credentials. */
export async function usageHttpError(res: Response, provider: string, secrets: string[]): Promise<Error> {
	let detail = "";
	try {
		const json = asRecord(await res.json());
		const error = asRecord(json?.error);
		detail = [...new Set([
			error?.status, error?.code, error?.message,
			typeof json?.error === "string" ? json.error : undefined,
			json?.error_description, json?.message,
		].filter((value): value is string => typeof value === "string"))].join(": ");
		for (const secret of secrets) {
			if (secret) detail = detail.replaceAll(secret, "[REDACTED]");
		}
		// API text is untrusted terminal output; strip control characters.
		detail = detail.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400);
	} catch {
		// HTML gateways, empty bodies, and unreadable responses still have a status.
	}
	const hint = res.status === 401 || res.status === 403 || /invalid_grant/.test(detail)
		? provider === "openai-codex" || provider === ANTIGRAVITY_POOL_ID
			? `; use /login for ${provider} or replace the environment token${res.status === 403 ? "; check account permissions/license if it persists" : ""}`
			: "; check API key credentials and account permissions"
		: "";
	return new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ""}${hint}`);
}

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

export interface RateLimitWindowSnapshot {
	used_percent?: number;
	limit_window_seconds?: number;
	reset_after_seconds?: number;
	reset_at?: number;
}

export interface CodexUsageResponse {
	plan_type?: string;
	rate_limit?: {
		allowed?: boolean;
		limit_reached?: boolean;
		primary_window?: RateLimitWindowSnapshot | null;
		secondary_window?: RateLimitWindowSnapshot | null;
	};
	rate_limit_reset_credits?: {
		available_count?: number;
		applicable_available_count?: number;
	} | null;
}

export function codexWindowKey(
	w: { limit_window_seconds?: number },
	fallback = "primary",
): string {
	const sec = w.limit_window_seconds;
	if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0)
		return fallback;
	if (sec >= 14_400 && sec <= 21_600) return "5h"; // ~5h (18000s)
	if (sec >= 72_000 && sec <= 100_000) return "daily"; // ~24h (86400s)
	if (sec >= 500_000 && sec <= 700_000) return "weekly"; // ~7d (604800s)
	if (sec >= 2_000_000 && sec <= 3_000_000) return "monthly"; // ~30d (2592000s)
	if (sec >= 3600) return `${Math.round(sec / 3600)}h`;
	return `${Math.round(sec / 60)}m`;
}

export function parseCodexUsage(json: CodexUsageResponse): UsageData {
	const windows: Record<string, number> = {};
	const resets: Record<string, number> = {};
	const addWindow = (
		window: RateLimitWindowSnapshot | null | undefined,
		fallback: string,
	): void => {
		if (!window) return;
		const percent = normalizePercent(window.used_percent);
		if (percent === undefined) return;
		let key = codexWindowKey(window, fallback);
		if (key in windows) key = "secondary";
		windows[key] = percent;
		if (typeof window.reset_at === "number" && Number.isFinite(window.reset_at)) {
			resets[key] = Math.max(0, window.reset_at * 1000);
		}
	};

	const hasSecondary = Boolean(json.rate_limit?.secondary_window);
	addWindow(json.rate_limit?.primary_window, hasSecondary ? "5h" : "weekly");
	addWindow(json.rate_limit?.secondary_window, "weekly");

	if (Object.keys(windows).length === 0) throw new Error("no usage data");
	const rawResetsLeft = json.rate_limit_reset_credits?.available_count;
	const resetsLeft =
		typeof rawResetsLeft === "number" && Number.isFinite(rawResetsLeft) && rawResetsLeft >= 0
			? Math.floor(rawResetsLeft)
			: undefined;
	const normalized = normalizeUsageData({
		windows,
		plan: json.plan_type,
		resets,
		...(resetsLeft !== undefined ? { resetsLeft } : {}),
	});
	if (!normalized) throw new Error("no usage data");
	return normalized;
}

/** OpenAI Codex (ChatGPT subscription): 5h rolling & weekly primary/secondary windows + plan type. */
export const CODEX_WINDOW_LABELS: Record<string, string> = {
	"5h": "5h",
	weekly: "W",
	monthly: "M",
	daily: "1d",
};

export const codexCfg: ProviderCfg = {
	id: "openai-codex",
	async fetchUsage(signal?: AbortSignal) {
		const fromEnv = (
			process.env.OPENAI_CODEX_TOKEN ||
			process.env.CODEX_ACCESS_TOKEN ||
			process.env.CHATGPT_ACCESS_TOKEN
		)?.trim();
		const cred = fromEnv ? undefined : readStoredCredential("openai-codex");
		const access =
			(fromEnv && fromEnv.length > 0 ? fromEnv : undefined) ??
			(cred && cred.type === "oauth" ? cred.access : undefined);
		if (!access) throw new MissingCredentialError("no OAuth token for openai-codex");

		return fetchCodexUsage(access, signal);
	},
	render(data, theme, _modelId, style = "bars") {
		const w = data.windows;
		const parts: string[] = [];

		const orderedKeys = ["5h", "daily", "weekly", "monthly"];
		const seen = new Set<string>();

		for (const k of orderedKeys) {
			if (typeof w[k] === "number") {
				seen.add(k);
				const label = CODEX_WINDOW_LABELS[k] ?? k;
				parts.push(labeledWindow(label, w[k], data.resets, k, theme, style));
			}
		}

		for (const [k, v] of Object.entries(w)) {
			if (!seen.has(k) && typeof v === "number") {
				parts.push(labeledWindow(k, v, data.resets, k, theme, style));
			}
		}

		if (typeof data.resetsLeft === "number" && data.resetsLeft > 0) {
			const label = `${data.resetsLeft} reset${data.resetsLeft === 1 ? "" : "s"} left`;
			parts.push(theme.fg("dim", label));
		}

		if (parts.length === 0) return "";
		return joinParts(parts, theme);
	},
};

export async function fetchCodexUsage(access: string, signal?: AbortSignal, accountId?: string): Promise<UsageData> {
	const res = await fetch("https://chatgpt.com/backend-api/codex/usage", {
		headers: {
			Authorization: `Bearer ${access}`,
			"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
			Accept: "application/json",
			...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
		},
		signal: anySignal(signal, AbortSignal.timeout(10_000)),
	});
	if (!res.ok) throw await usageHttpError(res, "openai-codex", [access]);
	return parseCodexUsage(await res.json() as CodexUsageResponse);
}
