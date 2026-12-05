import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { AccountStore, accountDisplayName } from "../codex-pool/store.ts";
import {
	asRecord,
	finiteNumber,
	type UsageData,
} from "./data.ts";
import { MissingCredentialError, readStoredCredential } from "./core.ts";
import type { UsageStyle, ProviderCfg } from "./core.ts";
import { ctp, isColorTheme } from "./labels.ts";
import type { CtpColor } from "./labels.ts";
import { joinParts, formatBalance } from "./bars.ts";
import { fetchCodexUsage, anySignal, usageHttpError, codexCfg } from "./providers-core.ts";

/** HMS exposes account quota on the non-billable model-list response. */
export const hmsCfg: ProviderCfg = {
	id: "hms",
	sharedCache: false,
	async fetchUsage(signal) {
		let keys: string[] = [];
		let fd: number | undefined;
		try {
			fd = fs.openSync(path.join(getAgentDir(), "hms-pool.json"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Cannot open private HMS pool");
		}
		if (fd !== undefined) {
			try {
				const stat = fs.fstatSync(fd);
				if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 ||
					(process.getuid && stat.uid !== process.getuid())) throw new Error();
				const config = JSON.parse(fs.readFileSync(fd, "utf8"));
				if (config.baseUrl !== "https://100milionseek.top/v1" || !Array.isArray(config.keys) ||
					!config.keys.length || config.keys.some((key: unknown) => typeof key !== "string" || !key.trim())) throw new Error();
				keys = [...new Set<string>(config.keys)];
			} catch { throw new Error("Invalid private HMS pool (requires owner-only 0600 file)"); }
			finally { fs.closeSync(fd); }
		} else {
			const cred = readStoredCredential("hms");
			const key = (cred?.type === "api_key" ? cred.key : undefined) || process.env.HMS_API_KEY?.trim();
			if (!key) throw new MissingCredentialError("no API key (HMS_API_KEY or auth.json)");
			keys = [key];
		}
		const quotas = await Promise.all(keys.map(async (key, index) => {
			let res: Response;
			try {
				res = await fetch("https://100milionseek.top/v1/models", {
					headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
					redirect: "error",
					signal: anySignal(signal, AbortSignal.timeout(10_000)),
				});
			} catch { throw new Error(`HMS key ${index + 1}: quota unavailable; pool total unknown`); }
			await res.body?.cancel();
			if (!res.ok) throw new Error(`HMS key ${index + 1}: HTTP ${res.status}; pool total unknown`);
			const limit = Number(res.headers.get("x-quota-limit") ?? NaN);
			const used = Number(res.headers.get("x-quota-used") ?? NaN);
			const remaining = Number(res.headers.get("x-quota-remaining") ?? Math.max(0, limit - used));
			const reset = Date.parse(res.headers.get("x-quota-reset") ?? "");
			if (!Number.isSafeInteger(limit) || limit <= 0 || !Number.isSafeInteger(used) || used < 0 ||
				!Number.isSafeInteger(remaining) || remaining < 0 || remaining > limit || !Number.isFinite(reset)) {
				throw new Error("HMS returned invalid quota headers; pool total unknown");
			}
			return { limit, remaining, reset };
		}));
		const limit = quotas.reduce((sum, quota) => sum + quota.limit, 0);
		const remaining = quotas.reduce((sum, quota) => sum + quota.remaining, 0);
		return {
			windows: { daily: (limit - remaining) / limit * 100 },
			resets: { daily: Math.min(...quotas.map((quota) => quota.reset)) },
			plan: `${remaining.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")} tokens left · ${keys.length} key${keys.length === 1 ? "" : "s"} (UTC day)`,
		};
	},
	render(data, theme, modelId, style) {
		return joinParts([codexCfg.render(data, theme, modelId, style), theme.fg("dim", data.plan ?? "HMS")].filter(Boolean), theme);
	},
};

export const xingchiapiCfg: ProviderCfg = {
	id: "xingchiapi",
	sharedCache: false,
	async fetchUsage(signal, ctx) {
		const registry = ctx?.modelRegistry;
		const model = ctx?.model?.provider === "xingchiapi"
			? ctx.model
			: registry?.getAll().find((candidate) => candidate.provider === "xingchiapi");
		if (!registry || !model) throw new MissingCredentialError("no configured model for xingchiapi");
		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok) throw new Error("Unable to resolve credentials for xingchiapi; check provider configuration");
		const baseUrl = auth.baseUrl ?? model.baseUrl;
		const url = new URL(baseUrl);
		if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
			throw new Error("xingchiapi requires an HTTP(S) base URL without credentials, query, or fragment");
		}
		const basePath = url.pathname.replace(/\/+$/, "");
		if (!basePath.endsWith("/v1")) throw new Error("xingchiapi base URL must end in /v1");
		url.pathname = `${basePath}/usage`;
		const headers = new Headers({ Accept: "application/json" });
		if (auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
		for (const [name, value] of Object.entries(auth.headers ?? {})) {
			if (value === null) headers.delete(name);
			else headers.set(name, value);
		}
		if (!headers.has("Authorization")) throw new MissingCredentialError("no API key for xingchiapi");
		const res = await fetch(url, {
			headers,
			redirect: "error",
			signal: anySignal(signal, AbortSignal.timeout(10_000)),
		});
		if (!res.ok) throw await usageHttpError(res, "xingchiapi", [auth.apiKey ?? "", headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "", ...headers.values()]);
		const json = asRecord(await res.json());
		if (!json || json.isValid === false) throw new Error("xingchiapi reported an invalid API key");
		const remaining = finiteNumber(json.remaining ?? json.balance);
		if (remaining === undefined) throw new Error("xingchiapi returned no numeric balance");
		if (typeof json.unit !== "string" || !/^[A-Z]{3}$/.test(json.unit)) throw new Error("xingchiapi returned an invalid currency");
		const unit = json.unit;
		const today = asRecord(asRecord(json.usage)?.today);
		const details = [
			"xingchiapi",
			json.mode === "unrestricted" ? "unrestricted" : undefined,
			Number.isSafeInteger(today?.requests) && Number(today?.requests) >= 0 ? `${today?.requests} requests today` : undefined,
		].filter((value): value is string => Boolean(value));
		return {
			windows: {},
			balance: { currency: unit, total: remaining },
			...(details.length > 0 ? { plan: details.join(" · ") } : {}),
		};
	},
	render(data, theme) {
		const colored = isColorTheme(theme);
		const vivid = colored && (!("appearance" in theme) || theme.appearance !== "light");
		const paint = (color: CtpColor, fallback: string, text: string) => vivid ? ctp(color, text) : theme.fg(fallback, text);
		const plan = data.plan?.split(" · ") ?? [];
		const requests = plan.find((part) => /^\d+ requests today$/.test(part));
		const balance = data.balance;
		const amount = balance ? formatBalance(balance) : undefined;
		const values = [
			balance && amount && `${paint(balance.total < 0 ? "red" : "green", balance.total < 0 ? "error" : "success", colored ? `\x1b[1m${amount}\x1b[22m` : amount)} ${theme.fg("muted", "balance")}`,
			requests && `${paint("lavender", "accent", requests.replace(" requests today", ""))} ${theme.fg("muted", "req today")}`,
			...plan.filter((part) => part !== "xingchiapi" && part !== requests).map((part) => theme.fg("muted", part)),
		].filter(Boolean);
		return paint("mauve", "accent", "xingchi") + (values.length ? `  ${values.join("   ")}` : "");
	},
};

export const codexPoolCfg: ProviderCfg = {
	id: "codex-pool",
	sharedCache: false,
	async fetchUsage(signal) {
		const store = new AccountStore(path.join(getAgentDir(), "codex-accounts.json"));
		const { accounts, preferred } = await store.read(signal);
		// Usage polling is read-only: token rotation remains owned by the pool.
		const usable = accounts.filter((account) => !account.needsLogin && account.credential.expires > Date.now());
		if (!usable.length) throw new MissingCredentialError("no unexpired accounts for codex-pool; sign in or use the pool to refresh credentials");
		const windows: Record<string, number> = {};
		const resets: Record<string, number> = {};
		const accountUsage: NonNullable<UsageData["accounts"]> = [];
		const names = accounts.map((account, index) => accountDisplayName(account.credential, `Account ${index + 1}`));
		for (const account of usable) {
			const index = accounts.indexOf(account);
			const name = names[index];
			const labelName = names.filter((label) => label === name).length > 1 ? `${name} (Account ${index + 1})` : name;
			const active = account.id === (usable.some((a) => a.id === preferred) ? preferred : usable[0].id);
			let data: UsageData;
			try {
				data = await fetchCodexUsage(account.credential.access, signal,
					typeof account.credential.accountId === "string" ? account.credential.accountId : undefined);
			} catch (error) {
				signal?.throwIfAborted();
				let message = error instanceof Error ? error.message : "Usage request failed";
				for (const secret of [account.credential.access, account.credential.refresh]) {
					if (secret) message = message.replaceAll(secret, "[REDACTED]");
				}
				message = message.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
				accountUsage.push({ id: account.id, name: labelName, active, windows: {}, error: message });
				continue;
			}
			accountUsage.push({ id: account.id, name: labelName, plan: data.plan, active, windows: data.windows, resets: data.resets });
			for (const [key, percent] of Object.entries(data.windows)) {
				const label = `${labelName} ${key}`;
				windows[label] = percent;
				if (data.resets?.[key] !== undefined) resets[label] = data.resets[key];
			}
		}
		return { windows, resets, accounts: accountUsage, plan: `codex-pool (${usable.length}/${accounts.length} accounts)` };
	},
	render: codexCfg.render,
};

export function renderCodexPoolFooter(data: UsageData, theme: { fg(color: string, text: string): string }, selectedId?: string, style: UsageStyle = "bars"): string {
	const accounts = data.accounts ?? [];
	const account = selectedId ? accounts.find((item) => item.id === selectedId) : accounts.find((item) => item.active);
	if (!account) return theme.fg("dim", selectedId ? "Codex · usage pending" : "Codex · awaiting request");
	const name = account.name ?? "Account";
	const short = name.split("@")[0];
	const label = accounts.filter((item) => (item.name ?? "Account").split("@")[0] === short).length > 1 ? name : short;
	const nameTag = isColorTheme(theme) ? ctp("subtext0", label) : theme.fg("muted", label);
	return joinParts([nameTag, account.error ? theme.fg("warning", `⚠ ${account.error}`) : codexCfg.render(account, theme, undefined, style)].filter(Boolean), theme);
}

/** codex-lb /v1/usage reports used credits, not account_pool_usage's remaining %. */
export function parseCodexLbUsage(value: unknown): UsageData {
	const json = asRecord(value);
	const windows: Record<string, number> = {};
	const resets: Record<string, number> = {};
	const pool = asRecord(json?.account_pool_usage);
	for (const [field, label] of [["primary", "5h"], ["secondary", "W"]] as const) {
		const remaining = finiteNumber(pool?.[field]);
		if (remaining !== undefined && remaining >= 0 && remaining <= 100) {
			windows[`Pool ${label} used`] = Math.round((100 - remaining + Number.EPSILON) * 10) / 10;
		}
	}
	const limits = Array.isArray(json?.limits) ? json.limits : [];
	for (const item of limits) {
		const limit = asRecord(item);
		const max = finiteNumber(limit?.max_value);
		const used = finiteNumber(limit?.current_value);
		if (max === undefined || max <= 0 || used === undefined || used < 0) continue;
		const period = limit?.limit_window;
		const kind = limit?.limit_type;
		if (typeof period !== "string" || !/^[a-zA-Z0-9_-]+$/.test(period)) continue;
		if (typeof kind !== "string" || !/^[a-zA-Z0-9_-]+$/.test(kind)) continue;
		const model = typeof limit?.model_filter === "string"
			? limit.model_filter.replace(/[^a-zA-Z0-9_.:/-]/g, "_").slice(0, 100) : "";
		const key = `Limit ${period === "7d" ? "W" : period}${kind === "credits" ? "" : ` ${kind}`}${model ? ` (${model})` : ""} used`;
		windows[key] = Math.round(Math.min(100, used / max * 100) * 10) / 10;
		const reset = typeof limit?.reset_at === "string" ? Date.parse(limit.reset_at) : NaN;
		if (Number.isFinite(reset) && reset >= 0) resets[key] = reset;
	}
	if (!Object.keys(windows).length) throw new Error("codex-lb reported no quota limits (limits may be unset or hidden)");
	return { windows, resets, plan: "codex-lb" };
}

export function codexLbUsageUrl(baseUrl: string): string {
	const url = new URL(baseUrl);
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
		throw new Error("codex-lb requires an HTTP(S) base URL without credentials, query, or fragment");
	}
	const base = url.pathname.replace(/\/+$/, "");
	if (!base.endsWith("/v1")) throw new Error("codex-lb base URL must end in /v1");
	url.pathname = `${base}/usage`;
	return url.toString();
}

export function createCodexLbCfg(id: string): ProviderCfg {
	return {
		id,
		// Provider IDs can point at different hosts/keys in different sessions.
		// Keep proxy quotas session-local rather than sharing the ID-only disk cache.
		sharedCache: false,
		async fetchUsage(signal, ctx) {
			const registry = ctx?.modelRegistry;
			const model = ctx?.model?.provider === id ? ctx.model : registry?.getAll().find((m) => m.provider === id);
			if (!registry || !model) throw new MissingCredentialError(`no configured model for ${id}`);
			const auth = await registry.getApiKeyAndHeaders(model);
			if (!auth.ok) throw new Error(`Unable to resolve credentials for ${id}; check provider configuration`);
			const headers = new Headers({ Accept: "application/json" });
			if (auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
			for (const [name, value] of Object.entries(auth.headers ?? {})) {
				if (value === null) headers.delete(name);
				else headers.set(name, value);
			}
			if (!headers.has("Authorization")) throw new MissingCredentialError(`no API key for ${id}`);
			const res = await fetch(codexLbUsageUrl(auth.baseUrl ?? model.baseUrl), {
				headers,
				redirect: "error",
				signal: anySignal(signal, AbortSignal.timeout(10_000)),
			});
			if (!res.ok) throw await usageHttpError(res, id, [
				auth.apiKey ?? "", headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "", ...headers.values(),
			]);
			return parseCodexLbUsage(await res.json());
		},
		render: codexCfg.render,
	};
}
