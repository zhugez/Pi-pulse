import { INTERVAL_MS, COOLDOWN_MS, MIN_FETCH_GAP_MS, ERROR_BACKOFF_BASE_MS, ERROR_BACKOFF_CAP_MS, RESET_CATCH_DELAY_MS } from "./core.ts";
import type { ProviderState, StatusCtx } from "./core.ts";
import { jitter, earliestReset } from "./timing.ts";

export function freshState(): ProviderState {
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

/**
 * Return ctx.ui, or undefined when the session ctx is stale — i.e. the
 * session was replaced or reloaded while we were awaiting a fetch. UI
 * writes are dropped silently in that case instead of throwing the
 * "extension ctx is stale" error (which used to escape as an
 * uncaughtException and kill pi).
 */
export function safeUi(ctx: StatusCtx): StatusCtx["ui"] | undefined {
	try {
		const ui = ctx.ui;
		void ui.theme;
		return ui;
	} catch {
		return undefined;
	}
}

export function safeModel(ctx: StatusCtx): StatusCtx["model"] | undefined {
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
export function nextDelay(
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
