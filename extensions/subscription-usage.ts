/**
 * Subscription usage extension.
 *
 * Shows usage for the active subscription-backed provider as a minimal
 * width-aware widget below the editor. Wide terminals show bars; narrow
 * terminals use percentages and wrap rather than dropping quota windows:
 *
 *   R: ░░░░░░ 4% ~4h · W: ██████ 97% ~8h · M: █████░░░ 62% ~20d
 *   Peak ~2h · R: ░░░░░░ 4% ~4h                  ← DeepSeek peak hours
 *   5h: ░░░░░░ 1% ~4h · W: ░░░░░░ 0% ~6d
 *   Off-Peak ~5h · $12.34                        ← DeepSeek API balance
 *
 * `/usage` shows the detailed readout for all providers;
 * `/usage toggle [bars|percent|off]` cycles bars → bare percentages →
 * hidden (or jumps straight to the given mode); the choice persists in
 * ~/.pi/agent/subscription-usage-prefs.json.
 *
 * `/usage refresh [active|<provider>|all]` force-refetches the active provider
 * by default; `all` explicitly checks every configured usage provider.
 *
 * Each window also shows a compact countdown (~) until it resets. OpenCode
 * reports `resetsAt` (ISO) per window; Codex reports `reset_at` (epoch s);
 * Antigravity reports `resetTime` (ISO) per bucket. DeepSeek bills on two UTC
 * peak windows, UTC weekdays only (01:00–04:00 and 06:00–10:00 UTC), rendered in
 * local time, and the DeepSeek API provider additionally shows the account
 * balance from `GET /user/balance`.
 *
 * Fetch strategy (adaptive, no spam):
 * - Fetch on session start, model switch, and right after an agent turn
 *   settles (agent_settled), gated by a 60s cooldown unless a usage window
 *   is about to flip.
 * - Idle scheduling is reset-aware: it wakes shortly after a usage window
 *   resets so fresh pools show up promptly, backs off exponentially
 *   (20s → 30min) on API failures, and jitters ±20% so timers don't sync
 *   across sessions.
 *
 * Built-in API keys resolve from env first, then auth.json. Opted-in codex-lb
 * providers use Pi's model registry for their own URL, credentials and headers.
 * The direct Codex endpoint requires a browser User-Agent to pass Cloudflare.
 */

import fs from "node:fs";
import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
	asRecord,
	normalizeUsageData,
	type UsageData,
} from "./subscription-usage/data.ts";
import { MissingCredentialError, INTERVAL_MS, COOLDOWN_MS, MIN_FETCH_GAP_MS, ERROR_BACKOFF_BASE_MS, ERROR_BACKOFF_CAP_MS, RESET_CATCH_DELAY_MS, usageCachePath, usageDiskCache, USAGE_STYLES, USAGE_MODES, normalizeUsageStyle, normalizeUsageMode, normalizePrefs, loadPrefs, savePrefs } from "./subscription-usage/core.ts";
import type { UsageStyle, UsageMode, UsagePrefs, ProviderCfg, RefreshOutcome, RefreshResult, StatusCtx, ProviderState } from "./subscription-usage/core.ts";
import { cap, resetLabel, ctp, isColorTheme, dockLabel } from "./subscription-usage/labels.ts";
import { bar, windowSegment, detailBar, fetchAgeLabel, formatBalance } from "./subscription-usage/bars.ts";
import { formatUsageDetails } from "./subscription-usage/usage-render.ts";
import { jitter, DEEPSEEK_PEAK_WINDOWS, isDeepSeekPeakDay, formatLocalTimeRange, formatDeepSeekPeakWindows, getDeepSeekPeakInfo, usesDeepSeekPeakPricing, deepSeekPeakTag, earliestReset } from "./subscription-usage/timing.ts";
import type { DeepSeekPeakInfo } from "./subscription-usage/timing.ts";
import { anySignal, opencodeCfg, deepseekCfg, codexWindowKey, parseCodexUsage, codexCfg } from "./subscription-usage/providers-core.ts";
import type { RateLimitWindowSnapshot, CodexUsageResponse } from "./subscription-usage/providers-core.ts";
import { hmsCfg, xingchiapiCfg, codexPoolCfg, renderCodexPoolFooter, parseCodexLbUsage, codexLbUsageUrl, createCodexLbCfg } from "./subscription-usage/providers-proxy.ts";
import { antigravityEndpointCandidates } from "./subscription-usage/antigravity-token.ts";
import { antigravityCfg } from "./subscription-usage/antigravity-usage.ts";
import { claudeCliCfg, usageProviderCfgs, resolveRefreshTargets, formatRefreshNotice } from "./subscription-usage/registry.ts";
import { renderModelHealth, renderSessionTelemetry } from "./subscription-usage/telemetry.ts";
import type { ModelHealth, SessionTelemetry } from "./subscription-usage/telemetry.ts";
export { renderModelHealth, renderSessionTelemetry };
export type { SessionTelemetry };
export { claudeCliCfg, usageProviderCfgs, resolveRefreshTargets, formatRefreshNotice };
export { antigravityCfg };
export { antigravityEndpointCandidates };
export { hmsCfg, xingchiapiCfg, codexPoolCfg, renderCodexPoolFooter, parseCodexLbUsage, codexLbUsageUrl, createCodexLbCfg };
export { opencodeCfg, deepseekCfg, codexWindowKey, parseCodexUsage, codexCfg };
export type { RateLimitWindowSnapshot, CodexUsageResponse };
export { DEEPSEEK_PEAK_WINDOWS, isDeepSeekPeakDay, formatLocalTimeRange, formatDeepSeekPeakWindows, getDeepSeekPeakInfo, usesDeepSeekPeakPricing, deepSeekPeakTag, earliestReset };
export type { DeepSeekPeakInfo };
export { formatUsageDetails };
export { bar, windowSegment, detailBar, fetchAgeLabel, formatBalance };
export { cap, resetLabel };
export { MissingCredentialError, USAGE_STYLES, USAGE_MODES, normalizeUsageStyle, normalizeUsageMode, normalizePrefs };
export type { UsageStyle, UsageMode, UsagePrefs, RefreshOutcome, RefreshResult };

// Per module instance, as before: a re-import under another HOME gets its own path and cache.
const CACHE_PATH = usageCachePath();
const diskCache = usageDiskCache(CACHE_PATH);

// Preserve the existing extension's exports for callers and tests.
export { normalizeUsageData, type UsageBalance, type UsageData } from "./subscription-usage/data.ts";

export default function (pi: ExtensionAPI) {
	const cache = new Map<string, ProviderState>();
	let currentCtx: StatusCtx | undefined;
	let selectedPoolAccount: string | undefined;
	let checkAbort: AbortController | undefined;
	let healthTimer: ReturnType<typeof setTimeout> | undefined;
	let checkGeneration = 0;
	const health = new Map<string, ModelHealth>();
	const healthKey = (model: NonNullable<StatusCtx["model"]>) => `${model.provider}/${model.id}`;
	function healthLines(): string[] {
		if (!health.size) return [];
		const label = (value: string) => value.replace(/\p{Cc}/gu, " ").slice(0, 140);
		return [`Model checks · ${health.size} models · auto 60s after each sweep · may use credits`,
			...[...health].map(([key, result]) => `${label(key)}: ${result.ok === undefined ? "checking…" : result.ok ? "OK" : "failed (no usable response)"}` +
				(result.checkedAt !== undefined ? ` · ${result.elapsed}ms · ${Math.max(0, Math.floor((Date.now() - result.checkedAt) / 1000))}s ago` : ""))];
	}
	function renderHealth(ctx: StatusCtx) {
		renderTelemetry(ctx);
	}
	function clearHealth(ctx: StatusCtx) {
		checkGeneration++;
		clearTimeout(healthTimer);
		healthTimer = undefined;
		checkAbort?.abort();
		checkAbort = undefined;
		if (!health.size) return;
		health.clear();
		renderTelemetry(ctx);
	}
	async function probeModels(ctx: StatusCtx, models: NonNullable<StatusCtx["model"]>[]) {
		if (checkAbort || mode === "off" || !models.length) return;
		clearTimeout(healthTimer);
		healthTimer = undefined;
		const generation = checkGeneration;
		const controller = new AbortController();
		checkAbort = controller;
		for (const model of models) if (!health.has(healthKey(model))) health.set(healthKey(model), {});
		renderHealth(ctx);
		let index = 0;
		// Two workers bound request concurrency. The next sweep starts only after this one settles.
		const worker = async () => {
			while (index < models.length && !controller.signal.aborted) {
				const model = models[index++];
				const started = Date.now();
				const request = new AbortController();
				const signal = anySignal(controller.signal, request.signal);
				let timer: ReturnType<typeof setTimeout> | undefined;
				let rejectCancelled!: () => void;
				const cancelled = new Promise<never>((_resolve, reject) => {
					rejectCancelled = () => reject(new Error("Model check cancelled"));
					controller.signal.addEventListener("abort", rejectCancelled, { once: true });
					timer = setTimeout(() => { request.abort(); reject(new Error("Model check timed out")); }, 30_000);
				});
				let ok = false;
				try {
					const result = await Promise.race([ctx.modelRegistry!.streamSimple(model, {
						messages: [{ role: "user", content: "Reply OK.", timestamp: Date.now() }],
					}, { maxTokens: 64, signal }).result(), cancelled]);
					ok = !signal.aborted && ["stop", "length"].includes(result.stopReason) &&
						result.content.some((part) => part.type === "text" && part.text.trim().length > 0);
				} catch { /* Never display provider error bodies or credentials. */ }
				finally {
					clearTimeout(timer);
					controller.signal.removeEventListener("abort", rejectCancelled);
				}
				if (generation !== checkGeneration || controller.signal.aborted) return;
				health.set(healthKey(model), { ok, elapsed: Date.now() - started, checkedAt: Date.now() });
				renderHealth(currentCtx ?? ctx);
			}
		};
		try { await Promise.all([worker(), worker()]); }
		finally {
			if (checkAbort === controller) checkAbort = undefined;
			if (generation === checkGeneration && !controller.signal.aborted) {
				healthTimer = setTimeout(() => { healthTimer = undefined; if (currentCtx) startHealth(currentCtx); }, 60_000);
				healthTimer.unref?.();
			}
		}
	}
	function startHealth(ctx: StatusCtx) {
		if (mode === "off" || checkAbort || healthTimer) return;
		const all = ctx.modelRegistry?.getAll?.() ?? [];
		const models = [...new Map(all.filter((model) => ["hms", "xingchiapi"].includes(model.provider))
			.map((model) => [healthKey(model), model])).values()];
		const keys = new Set(models.map(healthKey));
		for (const key of health.keys()) if (!keys.has(key)) health.delete(key);
		void probeModels(ctx, models);
	}
	async function checkModel(ctx: UsageCmdCtx) {
		const model = safeModel(ctx);
		if (!model || !["hms", "xingchiapi"].includes(model.provider)) {
			ctx.ui.notify("Model checks support the active HMS or xingchiapi model only.", "warning"); return;
		}
		if (checkAbort) { ctx.ui.notify("Automatic model checks are running; see the live status.", "info"); return; }
		await probeModels(ctx, [model]);
		ctx.ui.notify(healthLines().join("\n"), "info");
	}
	const onPoolAccountSelected = (event: unknown) => {
		const id = asRecord(event)?.id;
		if (typeof id !== "string") return;
		selectedPoolAccount = id;
		const poolData = cache.get("codex-pool")?.lastData;
		if (poolData?.accounts) {
			for (const account of poolData.accounts) account.active = account.id === id;
		}
		const ui = currentCtx ? safeUi(currentCtx) : undefined;
		const data = cache.get("codex-pool")?.lastData;
		if (ui && data && mode !== "off") renderUi(ui, "codex-pool", renderCodexPoolFooter(data, ui.theme, id, mode));
	};
	let unsubscribePool = pi.events?.on("codex-pool:account-selected", onPoolAccountSelected);
	pi.on("session_start", () => {
		selectedPoolAccount = undefined;
		unsubscribePool?.();
		unsubscribePool = pi.events?.on("codex-pool:account-selected", onPoolAccountSelected);
	});
	pi.on("session_shutdown", () => { unsubscribePool?.(); });
	const prefs = loadPrefs();
	const cfgs = [...usageProviderCfgs, ...(prefs.codexLbProviders ?? [])
		.filter((id) => !usageProviderCfgs.some((cfg) => cfg.id === id))
		.map(createCodexLbCfg)];
	let mode: UsageMode = prefs.mode;

	let compactTelemetry: { scope: string; data: NonNullable<SessionTelemetry["compact"]> } | undefined;
	let fastTelemetry: { scope: string; data: NonNullable<SessionTelemetry["fast"]> } | undefined;
	let telemetryOwned = false;
	let dockVisible = false;
	let unsubscribeTelemetry: (() => void) | undefined;
	function telemetryScope(ctx: StatusCtx): string {
		const model = safeModel(ctx);
		return `${ctx.sessionManager?.getSessionId?.() ?? ""}:${model?.provider ?? ""}/${model?.id ?? ""}`;
	}
	function announceTelemetry(available: boolean): void {
		if (telemetryOwned === available) return;
		telemetryOwned = available;
		pi.events?.emit("pi-pulse:telemetry-dock:v1", { available });
	}
	function renderTelemetry(ctx: StatusCtx | undefined = currentCtx): void {
		if (!ctx) return;
		const ui = ctx.ui;
		const scope = telemetryScope(ctx);
		const state: SessionTelemetry = {
			compact: compactTelemetry?.scope === scope ? compactTelemetry.data : undefined,
			fast: fastTelemetry?.scope === scope ? fastTelemetry.data : undefined,
		};
		try {
			if (mode === "off" || (!health.size && !state.compact && !state.fast)) {
				if (dockVisible) {
					ui.setWidget?.("usage-model-health", undefined, { placement: "belowEditor" });
					ui.setStatus("usage-model-health", undefined);
					dockVisible = false;
				}
				announceTelemetry(false);
				return;
			}
			if (!ui.setWidget) {
				ui.setStatus("usage-model-health", health.size ? renderModelHealth(health, ui.theme, 1000).join(" ") : undefined);
				dockVisible = !!health.size;
				announceTelemetry(false);
				return;
			}
			ui.setStatus("usage-model-health", undefined);
			ui.setWidget("usage-model-health", (_tui, theme) => ({
				invalidate() {},
				render: (width: number) => mode !== "off" ? renderModelHealth(health, theme, width, state) : [],
			}), { placement: "belowEditor" });
			dockVisible = true;
			announceTelemetry(!!(state.compact || state.fast));
		} catch {
			announceTelemetry(false);
		}
	}
	function subscribeTelemetry(): void {
		unsubscribeTelemetry?.();
		unsubscribeTelemetry = pi.events?.on("pi-pulse:telemetry:v1", (value: unknown) => {
			const event = asRecord(value);
			if (!event || typeof event.scope !== "string") return;
			if (event.kind === "compact") {
				if (event.data == null) compactTelemetry = undefined;
				else {
					const data = asRecord(event.data);
					if (!data || (data.tokens !== null && (typeof data.tokens !== "number" || !Number.isFinite(data.tokens) || data.tokens < 0))
						|| typeof data.limit !== "number" || !Number.isFinite(data.limit) || data.limit <= 0
						|| typeof data.contextWindow !== "number" || !Number.isFinite(data.contextWindow) || data.contextWindow < data.limit) return;
					compactTelemetry = { scope: event.scope, data: { tokens: data.tokens, limit: data.limit, contextWindow: data.contextWindow } };
				}
			} else if (event.kind === "fast") {
				if (event.data == null) fastTelemetry = undefined;
				else if (event.data === "on" || event.data === "off" || event.data === "n/a") fastTelemetry = { scope: event.scope, data: event.data };
				else return;
			} else return;
			renderTelemetry();
		});
	}
	subscribeTelemetry();

	function renderUi(
		ui: StatusCtx["ui"] | undefined,
		providerId: string,
		text: string | undefined,
	): void {
		if (!ui) return;
		// The usage widget belongs to the active provider only: a fan-out
		// refresh must not leave widgets behind for providers we are not using.
		if (text !== undefined) {
			const activeProvider = currentCtx ? safeModel(currentCtx)?.provider : undefined;
			if (activeProvider !== providerId) return;
		}
		try {
			// Older/headless UI adapters may expose only setStatus.
			if (!ui.setWidget) {
				ui.setStatus(providerId, text === undefined ? undefined : providerId === "xingchiapi" ? text : `${dockLabel(ui.theme, "\u{f0628}", "usage")} ${text}`);
				return;
			}
			ui.setStatus(providerId, undefined);
			const widgetKey = `subscription-usage:${providerId}`;
			if (text === undefined) {
				ui.setWidget(widgetKey, undefined, { placement: "belowEditor" });
				return;
			}
			ui.setWidget(widgetKey, (_tui, theme) => ({
				invalidate() {},
				render(width: number): string[] {
					if (width < 1 || mode === "off") return [];
					const model = currentCtx ? safeModel(currentCtx) : undefined;
					if (model?.provider !== providerId) return [];
					const cfg = cfgs.find((c) => c.id === providerId);
					const state = cache.get(providerId);
					const label = providerId === "xingchiapi" ? "" : `${dockLabel(theme, "\u{f0628}", "usage")} `;
					if (!cfg || !state?.lastData) return wrapTextWithAnsi(`${label}${text}`, width);
					const data = state.lastData;
					const render = (style: UsageStyle) => {
						const value = cfg.id === "codex-pool" ? renderCodexPoolFooter(data, theme, selectedPoolAccount, style) : cfg.render(data, theme, model.id, style);
						return state.failStreak > 0 ? theme.fg("warning", `${value} ⚠`) : value;
					};
					const full = `${label}${render(mode)}`;
					if (visibleWidth(full) <= width) return [full];
					let compact = render("percent");
					if (data.plan === "codex-lb") {
						compact = `Used: ${compact.replace(/ used(?= )/g, "")}`;
					}
					return wrapTextWithAnsi(`${label}${compact}`, width);
				},
			}), { placement: "belowEditor" });
		} catch {
			// The session can be replaced between safeUi() and this write.
		}
	}

	/** Render `data` for a provider in the current style. */
	function renderText(
		cfg: ProviderCfg,
		data: UsageData,
		ui: StatusCtx["ui"],
		modelId?: string,
	): string {
		if (mode === "off") return "";
		return (cfg.id === "codex-pool" ? renderCodexPoolFooter(data, ui.theme, selectedPoolAccount, mode) : cfg.render(data, ui.theme, modelId, mode)) || `${cfg.id}: no data`;
	}

	function freshState(): ProviderState {
		return {
			lastFetch: 0,
			lastAttempt: 0,
			lastText: undefined,
			lastData: undefined,
			failStreak: 0,
			timer: undefined,
			timerDeadline: undefined,
			inFlight: undefined,
			requestId: 0,
			abortController: undefined,
		};
	}

	let cacheSyncTimer: ReturnType<typeof setTimeout> | undefined;
	let cacheWatcherActive = false;

	async function syncFromDisk(): Promise<void> {
		const ctx = currentCtx;
		if (!ctx || mode === "off") return;
		const ui = safeUi(ctx);
		if (!ui) return;
		const model = safeModel(ctx);
		const activeProvider = model?.provider;
		if (!activeProvider) return;
		const cfg = cfgs.find((c) => c.id === activeProvider);
		if (!cfg || cfg.sharedCache === false) return;

		const state = cache.get(cfg.id);
		if (!state) return;
		const requestId = state.requestId;
		const disk = (await diskCache.read())[cfg.id];
		// A delayed disk read must not revive a cleared provider or overwrite
		// a newer request after a model switch, hide, or session shutdown.
		if (cache.get(cfg.id) !== state || state.requestId !== requestId) return;
		if (!disk?.data || !Number.isFinite(disk.fetchedAt)) return;
		if (disk.fetchedAt > state.lastFetch) {
			state.lastFetch = disk.fetchedAt;
			state.lastData = disk.data;
			state.failStreak = 0;
			cache.set(cfg.id, state);
			state.lastText = renderText(cfg, disk.data, ui, model?.id);
			renderUi(ui, cfg.id, state.lastText);
			arm(cfg, ctx, nextDelay(state, Date.now(), model?.id, cfg.id));
		}
	}

	function scheduleDiskSync(): void {
		if (cacheSyncTimer) return;
		cacheSyncTimer = setTimeout(() => {
			cacheSyncTimer = undefined;
			void (async () => {
				try {
					await syncFromDisk();
				} catch (error) {
					console.error("[subscription-usage] cache sync failed:", error);
				}
			})();
		}, 100);
		cacheSyncTimer.unref?.();
	}

	function onDiskCacheChange(curr: fs.Stats, prev: fs.Stats): void {
		if (curr.mtimeMs !== prev.mtimeMs) scheduleDiskSync();
	}

	function startDiskCacheWatcher(): void {
		if (cacheWatcherActive) return;
		try {
			fs.watchFile(
				CACHE_PATH,
				{ interval: 1000, persistent: false },
				onDiskCacheChange,
			);
			cacheWatcherActive = true;
		} catch {
			// Ignore watch error if the cache path is not accessible yet.
		}
	}

	function stopDiskCacheWatcher(): void {
		if (!cacheWatcherActive) return;
		try {
			fs.unwatchFile(CACHE_PATH, onDiskCacheChange);
		} catch {
			// Ignore unwatch failure during shutdown.
		}
		cacheWatcherActive = false;
		if (cacheSyncTimer) clearTimeout(cacheSyncTimer);
		cacheSyncTimer = undefined;
	}

	/**
	 * Return ctx.ui, or undefined when the session ctx is stale — i.e. the
	 * session was replaced or reloaded while we were awaiting a fetch. UI
	 * writes are dropped silently in that case instead of throwing the
	 * "extension ctx is stale" error (which used to escape as an
	 * uncaughtException and kill pi).
	 */
	function safeUi(ctx: StatusCtx): StatusCtx["ui"] | undefined {
		try {
			const ui = ctx.ui;
			void ui.theme;
			return ui;
		} catch {
			return undefined;
		}
	}

	function safeModel(ctx: StatusCtx): StatusCtx["model"] | undefined {
		try {
			const model = ctx.model;
			if (model) {
				void model.provider;
				void model.id;
			}
			return model;
		} catch {
			return undefined;
		}
	}

	/**
	 * Next delay until the next fetch: exponential backoff while the API is
	 * failing; otherwise wake right after the nearest reset flips, or fall
	 * back to the idle interval.
	 */
	function nextDelay(
		state: ProviderState,
		now: number,
		modelId?: string,
		providerId?: string,
	): number {
		if (state.failStreak > 0) {
			const backoff = Math.min(
				ERROR_BACKOFF_BASE_MS * 2 ** (state.failStreak - 1),
				ERROR_BACKOFF_CAP_MS,
			);
			return jitter(backoff);
		}
		const reset = earliestReset(state.lastData, modelId, providerId, now);
		if (reset !== undefined) {
			const dt = reset - now;
			if (dt <= 0) {
				if (state.lastFetch >= reset) {
					return jitter(INTERVAL_MS);
				}
				return jitter(Math.min(COOLDOWN_MS, INTERVAL_MS));
			}
			if (dt < INTERVAL_MS + RESET_CATCH_DELAY_MS) {
				return Math.max(dt + RESET_CATCH_DELAY_MS, MIN_FETCH_GAP_MS);
			}
		}
		return jitter(INTERVAL_MS);
	}

	// `hard` (manual /usage refresh) also bypasses the MIN_FETCH_GAP_MS
	// burst guard, so one keystroke always performs a live provider request.
	async function refresh(
		cfg: ProviderCfg,
		ctx: StatusCtx,
		force: boolean,
		hard = false,
		scheduled = false,
	): Promise<RefreshOutcome> {
		const state = cache.get(cfg.id) ?? freshState();
		cache.set(cfg.id, state);
		if (state.inFlight && !hard) return state.inFlight;
		const requestId = state.requestId + 1;
		state.requestId = requestId;
		const isCurrentRequest = (): boolean =>
			cache.get(cfg.id) === state && state.requestId === requestId;

		state.abortController?.abort();
		const ac = new AbortController();
		state.abortController = ac;

		const request = (async (): Promise<RefreshOutcome> => {
			const now = Date.now();
			const model = safeModel(ctx);

			// Sync with disk cache if another session fetched newer data.
			const disk = cfg.sharedCache === false ? undefined : (await diskCache.read())[cfg.id];
			if (!isCurrentRequest()) return "cached";
			if (!disk?.data || !Number.isFinite(disk.fetchedAt)) {
				// No usable shared data; continue to the provider request.
			} else if (disk.fetchedAt > state.lastFetch) {
				state.lastFetch = disk.fetchedAt;
				state.lastData = disk.data;
				state.failStreak = 0;
			}

			// Event pokes (agent_settled) skip when we fetched moments ago, or
			// while the API is failing and no reset is about to flip. Forced
			// refetches (session start, model switch) always hit the API.
			const reset = earliestReset(state.lastData, model?.id, cfg.id, now);
			const resetSoon = reset !== undefined && reset - now < COOLDOWN_MS;
			if (
				!force &&
				!scheduled &&
				state.lastText !== undefined &&
				(now - state.lastAttempt < COOLDOWN_MS ||
					(state.failStreak > 0 && !resetSoon))
			) {
				const ui = safeUi(ctx);
				if (ui && state.lastData) {
					state.lastText = renderText(cfg, state.lastData, ui, model?.id);
				}
				renderUi(ui, cfg.id, state.lastText);
				return "cached";
			}

			// Even on forced poke, if disk was updated within MIN_FETCH_GAP_MS
			// (e.g. another session just fetched 2s ago), reuse it to avoid a
			// duplicate burst request. Manual /usage refresh (hard) skips this.
			if (!hard && now - state.lastFetch < MIN_FETCH_GAP_MS && state.lastData) {
				const ui = safeUi(ctx);
				if (ui) {
					state.lastText = renderText(cfg, state.lastData, ui, model?.id);
					renderUi(ui, cfg.id, state.lastText);
				}
				return "cached";
			}

			state.lastAttempt = now;
			state.lastError = undefined;
			try {
				const data = normalizeUsageData(await cfg.fetchUsage(ac.signal, ctx));
				if (!data) throw new Error("provider returned no valid usage data");
				const ui = safeUi(ctx);
				if (!ui || !isCurrentRequest()) return "cached";
				state.lastFetch = now;
				state.failStreak = 0;
				state.lastData = data;
				state.lastText = renderText(cfg, data, ui, model?.id);
				renderUi(ui, cfg.id, state.lastText);
				if (cfg.sharedCache !== false) await diskCache.write(cfg.id, data);
				return "fetched";
			} catch (err) {
				const ui = safeUi(ctx);
				if (!ui || !isCurrentRequest()) return "cached";
				if (err instanceof MissingCredentialError) {
					// No credential for this account: nothing was sent to the API, so
					// this is availability, not failure — no backoff, no error log.
					state.lastText = state.lastData
						? renderText(cfg, state.lastData, ui, model?.id)
						: ui.theme.fg("warning", `${cfg.id}: no key`);
					renderUi(ui, cfg.id, state.lastText);
					return "skipped";
				}
				state.failStreak += 1;
				state.lastError = err instanceof Error ? err.message : String(err);
				console.error(
					`[${cfg.id}-usage] fetch failed (${state.failStreak}×): ` +
						(err instanceof Error ? err.message : String(err)),
				);
				if (state.lastData) {
					const base = renderText(cfg, state.lastData, ui, model?.id);
					state.lastText = ui.theme.fg("warning", `${base} ⚠`);
					renderUi(ui, cfg.id, state.lastText);
				} else {
					state.lastText = ui.theme.fg("error", `${cfg.id}: err`);
					renderUi(ui, cfg.id, state.lastText);
				}
				return "failed";
			}
		})();
		state.inFlight = request;
		try {
			return await request;
		} finally {
			if (state.abortController === ac) state.abortController = undefined;
			if (state.inFlight === request) state.inFlight = undefined;
		}
	}

	/** (Re)arm the next scheduled fetch with a delay computed from the last outcome. */
	function arm(cfg: ProviderCfg, ctx: StatusCtx, delayMs: number) {
		const state = cache.get(cfg.id) ?? freshState();
		if (state.timer) clearTimeout(state.timer);
		cache.set(cfg.id, state);
		state.timerDeadline = Date.now() + delayMs;
		state.timer = setTimeout(() => {
			state.timer = undefined;
			state.timerDeadline = undefined;
			void (async () => {
				if (!safeUi(ctx) || cache.get(cfg.id) !== state) return;
				await refresh(cfg, ctx, false, false, true);
				if (!safeUi(ctx) || cache.get(cfg.id) !== state) return;
				const model = safeModel(ctx);
				arm(cfg, ctx, nextDelay(state, Date.now(), model?.id, cfg.id));
			})();
		}, delayMs);
		state.timer.unref?.();
	}

	/** Immediate refresh + rearm from the fresh outcome (used by events). */
	function poke(cfg: ProviderCfg, ctx: StatusCtx, force: boolean) {
		void (async () => {
			if (!safeUi(ctx)) return;
			const outcome = await refresh(cfg, ctx, force);
			const s = cache.get(cfg.id);
			const model = safeModel(ctx);
			if (s && safeUi(ctx)) {
				if (outcome === "fetched" || !s.timer) {
					arm(cfg, ctx, nextDelay(s, Date.now(), model?.id, cfg.id));
				}
			}
		})();
	}

	function clear(ctx: StatusCtx, key: string) {
		const state = cache.get(key);
		if (state?.timer) clearTimeout(state.timer);
		state?.abortController?.abort();
		cache.delete(key);
		renderUi(safeUi(ctx), key, undefined);
	}

	/** Route to the right provider config for the active model. */
	function route(ctx: StatusCtx, force: boolean) {
		currentCtx = ctx;
		renderTelemetry();
		pi.events?.emit("pi-pulse:telemetry-request:v1", {});
		if (mode === "off") clearHealth(ctx);
		else startHealth(ctx);
		pi.events?.emit("codex-pool:request-account", {});
		if (mode === "off") {
			stopDiskCacheWatcher();
			return;
		}
		const provider = safeModel(ctx)?.provider;
		const active = cfgs.find((c) => c.id === provider);
		for (const c of cfgs) {
			if (c !== active) clear(ctx, c.id);
		}
		if (active) {
			if (active.sharedCache === false) {
				stopDiskCacheWatcher();
				if (force) clear(ctx, active.id);
			} else startDiskCacheWatcher();
			poke(active, ctx, force);
		} else {
			stopDiskCacheWatcher();
		}
	}

	/**
	 * Shared `/usage` subcommand handlers — the single `usage` command
	 * registered below dispatches to these, so every usage control lives
	 * under one `/usage` command.
	 */
	type UsageCmdCtx = Parameters<
		Parameters<typeof pi.registerCommand>[1]["handler"]
	>[1];

	/** `/usage toggle [bars|percent|off]` — cycle the usage style or set it directly. */
	async function handleUsageToggle(args: string, ctx: UsageCmdCtx): Promise<void> {
		let next: UsageMode;
		const arg = args.trim().toLowerCase();
		if (arg) {
			const parsed = normalizeUsageMode(arg);
			if (!parsed) {
				ctx.ui.notify(
					`Unknown mode "${args.trim()}". Options: ${USAGE_MODES.join(", ")}`,
					"warning",
				);
				return;
			}
			next = parsed;
		} else {
			// Cycle: bars → percent → off → bars
			next = USAGE_MODES[(USAGE_MODES.indexOf(mode) + 1) % USAGE_MODES.length];
		}

		mode = next;
		await savePrefs({ ...prefs, mode });
		renderTelemetry();
		pi.events?.emit("pi-pulse:telemetry-request:v1", {});

		if (next === "off") {
			clearHealth(ctx);
			stopDiskCacheWatcher();
			// Hide: drop statuses and stop every timer/fetch for this session.
			for (const c of cfgs) clear(ctx, c.id);
			ctx.ui.notify("Subscription usage hidden (/usage toggle restores it)", "info");
			return;
		}

		// Re-render from cached data so the widget updates immediately.
		const model = safeModel(ctx);
		const cfg = cfgs.find((c) => c.id === model?.provider);
		const ui = safeUi(ctx);
		const state = cfg ? cache.get(cfg.id) : undefined;
		if (cfg && ui && state?.lastData) {
			state.lastText = renderText(cfg, state.lastData, ui, model?.id);
			renderUi(ui, cfg.id, state.lastText);
			// Leaving "off" killed this provider's timer — re-arm it.
			if (!state.timer)
				arm(cfg, ctx, nextDelay(state, Date.now(), model?.id, cfg.id));
		} else if (cfg && ui) {
			// Nothing usable cached (e.g. first reveal after hiding) — fetch now.
			poke(cfg, ctx, true);
		}
		startHealth(ctx);
		ctx.ui.notify(`Subscription usage style: ${next}`, "info");
	}

	/**
	 * `/usage refresh [active|<provider>|all]` — force a live refetch for the
	 * active provider by default, or the named/all providers, bypassing the
	 * cooldown and burst guards. Useful when the source API lags (e.g.
	 * Antigravity quota summary right after a reset) and you want to rule out
	 * client-side staleness in one keystroke.
	 */
	async function handleUsageRefresh(args: string, ctx: UsageCmdCtx): Promise<void> {
		if (mode === "off") {
			ctx.ui.notify(
				"Subscription usage is hidden; use /usage toggle to enable refreshes",
				"info",
			);
			return;
		}
		const targets = resolveRefreshTargets(args, cfgs, safeModel(ctx)?.provider);
		if (!targets) {
			if (!args.trim() || args.trim().toLowerCase() === "active") {
				ctx.ui.notify(`Usage is not configured for active provider "${safeModel(ctx)?.provider ?? "none"}". For codex-lb, add its provider ID to codexLbProviders in subscription-usage-prefs.json and reload. Use /usage refresh all only to check other providers.`, "warning");
				return;
			}
			ctx.ui.notify(
				`Unknown usage provider "${args.trim()}". Known: ${cfgs.map((c) => c.id).join(", ")}` +
				` (or "all"/"active")`,
				"warning",
			);
			return;
		}
		// Settle every target so one slow or failing provider cannot hide the
		// outcome of the others. `refresh()` reports rather than throws.
		const settled = await Promise.allSettled(
			targets.map(async (cfg): Promise<RefreshResult> => ({
				id: cfg.id,
				outcome: await refresh(cfg, ctx, true, true),
				error: cache.get(cfg.id)?.lastError,
			})),
		);
		const results: RefreshResult[] = settled.map((entry, index) =>
			entry.status === "fulfilled"
				? entry.value
				: { id: targets[index].id, outcome: "failed" as const },
		);
		// Only the provider active *now* owns the usage widget and the wake timer: a
		// fan-out must not leave stale widgets or polling loops behind.
		const current = safeModel(ctx);
		const activeCfg = cfgs.find((c) => c.id === current?.provider);
		const state = activeCfg ? cache.get(activeCfg.id) : undefined;
		if (activeCfg && state && safeUi(ctx))
			arm(activeCfg, ctx, nextDelay(state, Date.now(), current?.id, activeCfg.id));
		ctx.ui.notify(formatRefreshNotice(results), results.some((r) => r.outcome === "failed") ? "warning" : "info");
	}

	/**
	 * Single `/usage` command: bare `/usage` shows the detailed readout;
	 * `/usage toggle [bars|percent|off]` cycles the usage style;
	 * `/usage refresh [active|<provider>|all]` force-refetches the active usage
	 * provider by default, or the explicitly named/all providers.
	 */
	pi.registerCommand("usage", {
		description: "Show subscription usage (/usage | toggle | refresh [all|<provider>|active])",
		getArgumentCompletions: (prefix) => {
			const trimmed = prefix.trimStart();
			const spaceIndex = trimmed.indexOf(" ");
			if (spaceIndex === -1) {
				const subcommands = [
					{ value: "toggle", label: "toggle", description: "Cycle usage style: bars → percent → off" },
					{ value: "refresh", label: "refresh", description: "Force-refresh the active provider (or name one/all)" },
					{ value: "check", label: "check", description: "Test active HMS/xingchiapi inference (may use credits)" },
					{ value: "help", label: "help", description: "Show usage help" },
				];
				const filtered = subcommands.filter((sub) =>
					sub.value.startsWith(trimmed.toLowerCase()),
				);
				return filtered.length > 0 ? filtered : null;
			}
			const sub = trimmed.slice(0, spaceIndex).toLowerCase();
			const rest = trimmed.slice(spaceIndex + 1).trimStart().toLowerCase();
			if (sub === "toggle") {
				const modes = ["bars", "percent", "off"].map((m) => ({
					value: `toggle ${m}`,
					label: `toggle ${m}`,
					description: `Set usage style to ${m}`,
				}));
				const filtered = modes.filter((item) => item.value.startsWith(`toggle ${rest}`));
				return filtered.length > 0 ? filtered : null;
			}
			if (sub === "refresh") {
				const targets = [
					{
						value: "refresh all",
						label: "refresh all",
						description: "Force-refresh every usage provider",
					},
					{
						value: "refresh active",
						label: "refresh active",
						description: "Force-refresh the active provider only",
					},
					...cfgs.map((c) => ({
						value: `refresh ${c.id}`,
						label: `refresh ${c.id}`,
						description: `Force-refresh ${c.id} only`,
					})),
				];
				const filtered = targets.filter((item) => item.value.startsWith(`refresh ${rest}`));
				return filtered.length > 0 ? filtered : null;
			}
			return null;
		},
		handler: async (args, ctx) => {
			const trimmed = args.trim();
			const spaceIndex = trimmed.indexOf(" ");
			const sub = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
			const rest = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();
			switch (sub) {
				case "":
					break;
				case "toggle":
					await handleUsageToggle(rest, ctx);
					return;
				case "refresh":
					await handleUsageRefresh(rest, ctx);
					return;
				case "check":
					if (rest) { ctx.ui.notify("Usage: /usage check (active model only)", "warning"); return; }
					await checkModel(ctx);
					return;
				case "help":
					ctx.ui.notify(
						[
							"Subscription usage commands:",
							"• /usage — detailed usage for all providers",
							"• /usage check — test active HMS/xingchiapi inference (may use credits)",
							"• /usage toggle [bars|percent|off] — cycle or set usage style",
							"• /usage refresh [active|<provider>|all] — force-refresh usage (default: active)",
						].join("\n"),
						"info",
					);
					return;
				default:
					ctx.ui.notify(
						`Unknown subcommand "${sub}". Usage: /usage | toggle [bars|percent|off] | refresh`,
						"warning",
					);
					return;
			}

			// Bare `/usage`: detailed readout for all providers.
			const model = safeModel(ctx);
			const activeCfg = cfgs.find((c) => c.id === model?.provider);
			// One live fetch for the active provider; the rest render from cache
			// so one keystroke never fans out to every API.
			// While hidden (`off`) there are no fetches at all; render from cache.
			if (activeCfg && mode !== "off") {
				try {
					await refresh(activeCfg, ctx, true, true);
				} catch {
					// refresh() already renders usage errors; details fall back to cache below.
				}
				const s = cache.get(activeCfg.id);
				const current = safeModel(ctx);
				if (s && safeUi(ctx))
					arm(activeCfg, ctx, nextDelay(s, Date.now(), current?.id, activeCfg.id));
			}
			const uiTheme = safeUi(ctx)?.theme;
			const hasColor = isColorTheme(uiTheme);
			let sharedDisk: Record<string, { data?: UsageData; fetchedAt?: number }> | undefined;
			const resolved = await Promise.all(
				cfgs.map(async (cfg) => {
					const state = cache.get(cfg.id);
					let data = state?.lastData;
					let fetchedAt = state?.lastFetch;
					if (!data && cfg.sharedCache !== false) {
						try {
							sharedDisk ??= await diskCache.read();
							const disk = sharedDisk[cfg.id];
							if (disk?.data) {
								data = disk.data;
								fetchedAt = disk.fetchedAt;
							}
						} catch {
							// Disk cache is best-effort; missing data is reported below.
						}
					}
					return { cfg, data, fetchedAt, lastError: state?.lastError };
				}),
			);

			// Order: active provider first, then providers with data (freshest first), then empty providers
			const ordered = [...resolved].sort((a, b) => {
				const aActive = a.cfg === activeCfg ? 1 : 0;
				const bActive = b.cfg === activeCfg ? 1 : 0;
				if (aActive !== bActive) return bActive - aActive;
				const aHas = a.data ? 1 : 0;
				const bHas = b.data ? 1 : 0;
				if (aHas !== bHas) return bHas - aHas;
				return (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0);
			});

			const sections: string[] = healthLines().length ? [healthLines().join("\n")] : [];
			const emptyIds: string[] = [];
			const now = Date.now();
			for (const { cfg, data, fetchedAt, lastError } of ordered) {
				const isActive = cfg === activeCfg;
				const modelId = isActive ? model?.id : undefined;
				if (data) {
					sections.push(
						formatUsageDetails(cfg.id === "codex-pool" && selectedPoolAccount ? {
							...data,
							accounts: data.accounts?.map((account) => ({ ...account, active: account.id === selectedPoolAccount })),
						} : data, cfg.id, {
							modelId,
							fetchedAt,
							now,
							theme: uiTheme,
							active: isActive,
						}),
					);
				} else if (lastError || !hasColor) {
					const emptyMsg = lastError ?? "no usage data yet";
					sections.push(
						hasColor
							? `${ctp("red", `⚠ ${cfg.id}`)}${ctp("subtext0", `: ${emptyMsg}`)}`
							: `${cfg.id}: ${emptyMsg}`,
					);
				} else {
					emptyIds.push(cfg.id);
				}
			}
			if (emptyIds.length > 0) {
				const dot = ctp("surface2", " · ");
				sections.push(
					`${ctp("overlay1", "○ No data:")} ${emptyIds.map((id) => ctp("surface2", id)).join(dot)}`,
				);
			}
			const hiddenHint = mode === "off" ? "\n(Usage hidden — /usage toggle to restore it)" : "";
			ctx.ui.notify(sections.join("\n\n") + hiddenHint, "info");
		},
	});
	pi.on("session_start", async (_event, ctx) => {
		subscribeTelemetry();
		compactTelemetry = undefined;
		fastTelemetry = undefined;
		clearHealth(ctx);
		route(ctx, true);
	});

	pi.on("model_select", async (_event, ctx) => {
		route(ctx, true);
	});

	// Agent finished answering (incl. auto-retry/compaction settle) — usage
	// may have moved; the cooldown in refresh() decides if a real fetch is due.
	pi.on("agent_settled", async (_event, ctx) => {
		route(ctx, false);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		unsubscribeTelemetry?.();
		compactTelemetry = undefined;
		fastTelemetry = undefined;
		renderTelemetry(ctx);
		clearHealth(ctx);
		stopDiskCacheWatcher();
		if (cacheSyncTimer) {
			clearTimeout(cacheSyncTimer);
			cacheSyncTimer = undefined;
		}
		for (const c of cfgs) clear(ctx, c.id);
		currentCtx = undefined;
	});
}
