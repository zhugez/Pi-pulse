import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createUsageCache } from "./cache.ts";
import { Agent as UndiciAgent } from "undici";
import { PROVIDER_ID as ANTIGRAVITY_POOL_ID } from '../antigravity/models/models.ts';
import {
	asRecord,
	type UsageData,
} from "./data.ts";

export const ipv4Dispatcher = new UndiciAgent({
	connect: {
		autoSelectFamily: false,
		family: 4,
	},
});

export interface ApiKeyCredential {
	type: "api_key";
	key: string;
}

export interface OAuthCredential {
	type: "oauth";
	access: string;
	refresh?: string;
	expires?: number;
}

export type StoredCredential = ApiKeyCredential | OAuthCredential;

/**
 * Thrown when no usable credential (API key or OAuth token) exists for the
 * account. Kept distinct from real fetch failures so `/usage refresh` can
 * report a provider as unavailable instead of failed/retried.
 */
export class MissingCredentialError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MissingCredentialError";
	}
}

// Resolved per call so a module re-imported under another HOME reads that HOME.
const piAgentFile = (name: string): string => path.join(os.homedir(), ".pi", "agent", name);

export function readStoredCredential(providerId: string): StoredCredential | undefined {
	try {
		const raw = fs.readFileSync(piAgentFile("auth.json"), "utf8");
		const data = JSON.parse(raw) as Record<string, StoredCredential>;
		return data?.[providerId];
	} catch {
		return undefined;
	}
}

export function readAntigravityCredential(): StoredCredential | undefined {
  try {
    const raw = fs.readFileSync(path.join(getAgentDir(), 'auth.json'), 'utf8');
    const data = JSON.parse((raw || '{}').replace(/^\uFEFF/, '')) as Record<string, StoredCredential>;
    return data?.[ANTIGRAVITY_POOL_ID];
  } catch {
    return undefined;
  }
}

export const INTERVAL_MS = 5 * 60 * 1000; // idle refresh fallback
export const COOLDOWN_MS = 60 * 1000; // min gap between real fetches (event pokes)
export const MIN_FETCH_GAP_MS = 10_000; // absolute floor between API hits
export const ERROR_BACKOFF_BASE_MS = 20_000; // first failed retry waits 20s…
export const ERROR_BACKOFF_CAP_MS = 30 * 60 * 1000; // …capped at 30 min
export const RESET_CATCH_DELAY_MS = 5_000; // refetch shortly after a window flips
export const JITTER_RATIO = 0.2; // ±20%, avoid lockstep with other instances
export const BAR_CELLS = 6;
export const usageCachePath = (): string => piAgentFile("subscription-usage-cache.json");
const prefsPath = (): string => piAgentFile("subscription-usage-prefs.json");
const diskCaches = new Map<string, ReturnType<typeof createUsageCache>>();

/** One cache per path, shared across extension instances like the old module-level cache. */
export function usageDiskCache(cachePath = usageCachePath()): ReturnType<typeof createUsageCache> {
	let cache = diskCaches.get(cachePath);
	if (!cache) diskCaches.set(cachePath, (cache = createUsageCache(cachePath)));
	return cache;
}

/** Display style for usage windows: bar cells or bare percentages. */
export type UsageStyle = "bars" | "percent";

export const USAGE_STYLES: readonly UsageStyle[] = ["bars", "percent"];

/** Toggle states: both display styles plus fully hidden ("off"). */
export type UsageMode = UsageStyle | "off";

export const USAGE_MODES: readonly UsageMode[] = ["bars", "percent", "off"];

export function normalizeUsageStyle(value: unknown): UsageStyle | undefined {
	return typeof value === "string" && (USAGE_STYLES as string[]).includes(value)
		? (value as UsageStyle)
		: undefined;
}

export function normalizeUsageMode(value: unknown): UsageMode | undefined {
	return typeof value === "string" && (USAGE_MODES as string[]).includes(value)
		? (value as UsageMode)
		: undefined;
}

export interface UsagePrefs {
	mode: UsageMode;
	/** Explicit opt-in: never probe arbitrary OpenAI-compatible providers. */
	codexLbProviders?: string[];
}

/** Validate a parsed prefs file, falling back to defaults on anything odd. */
export function normalizePrefs(value: unknown): UsagePrefs {
	const record = asRecord(value);
	const codexLbProviders = Array.isArray(record?.codexLbProviders)
		? [...new Set(record.codexLbProviders.filter((id): id is string => typeof id === "string" && /^[a-zA-Z0-9_.-]+$/.test(id)))]
		: [];
	return {
		...(codexLbProviders.length ? { codexLbProviders } : {}),
		mode:
			normalizeUsageMode(record?.mode) ??
			// Legacy pref files wrote { style } before the cycle toggle existed.
			normalizeUsageStyle(record?.style) ??
			"bars",
	};
}

export function loadPrefs(): UsagePrefs {
	try {
		return normalizePrefs(
			JSON.parse(fs.readFileSync(prefsPath(), "utf8")) as unknown,
		);
	} catch {
		return { mode: "bars" };
	}
}

export async function savePrefs(prefs: UsagePrefs): Promise<void> {
	try {
		await fs.promises.mkdir(path.dirname(prefsPath()), { recursive: true });
		await fs.promises.writeFile(
			prefsPath(),
			`${JSON.stringify(prefs, null, 2)}\n`,
			"utf8",
		);
	} catch (error) {
		console.error("[subscription-usage] failed to save usage prefs:", error);
	}
}

export interface ProviderCfg {
	id: string;
	fetchUsage: (signal?: AbortSignal, ctx?: StatusCtx) => Promise<UsageData>;
	sharedCache?: boolean;
	render: (
		data: UsageData,
		theme: { fg(color: string, text: string): string },
		modelId?: string,
		style?: UsageStyle,
	) => string;
}

/**
 * Result of one provider refresh: fresh data, reused cache, no credential
 * for the account (nothing was requested), or a real fetch failure.
 */
export type RefreshOutcome = "fetched" | "cached" | "skipped" | "failed";

export interface RefreshResult {
	id: string;
	outcome: RefreshOutcome;
	error?: string;
}

export interface StatusCtx {
	sessionManager?: ExtensionContext["sessionManager"];
	model?: ExtensionContext["model"];
	modelRegistry?: ExtensionContext["modelRegistry"];
	ui: {
		setStatus(key: string, text: string | undefined): void;
		setWidget?: ExtensionContext["ui"]["setWidget"];
		theme: { fg(color: string, text: string): string };
	};
}

/** Per-provider scheduler state: timers, backoff counter, cached results. */
export interface ProviderState {
	lastError?: string;
	lastFetch: number; // when we last successfully retrieved fresh data from API/cache
	lastAttempt: number; // when we last attempted a fetch
	lastText: string | undefined;
	lastData: UsageData | undefined; // last successful payload (reset times)
	failStreak: number; // consecutive failures → exponential backoff
	timer: ReturnType<typeof setTimeout> | undefined;
	timerDeadline?: number;
	inFlight: Promise<RefreshOutcome> | undefined;
	requestId: number;
	abortController?: AbortController;
}
