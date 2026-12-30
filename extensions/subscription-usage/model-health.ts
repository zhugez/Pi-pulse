import type { StatusCtx, UsageMode } from "./core.ts";
import { anySignal } from "./providers-core.ts";
import type { ModelHealth } from "./telemetry.ts";

/** Providers whose models get inference checks. Each check is a billable request. */
export const HEALTH_PROVIDERS: readonly string[] = ["meoai", "museapi", "xingchiapi"];

export type ModelHealthDeps = Readonly<{
	health: Map<string, ModelHealth>;
	getMode: () => UsageMode;
	getCurrentCtx: () => StatusCtx | undefined;
	renderTelemetry: (ctx: StatusCtx) => void;
}>;

export function createModelHealth(deps: ModelHealthDeps) {
	const health = deps.health;
	let checkAbort: AbortController | undefined;
	let healthTimer: ReturnType<typeof setTimeout> | undefined;
	let checkGeneration = 0;
	const healthKey = (model: NonNullable<StatusCtx["model"]>) => `${model.provider}/${model.id}`;
	function healthLines(): string[] {
		if (!health.size) return [];
		const label = (value: string) => value.replace(/\p{Cc}/gu, " ").slice(0, 140);
		return [`Model checks · ${health.size} models · auto 60s after each sweep · may use credits`,
			...[...health].map(([key, result]) => `${label(key)}: ${result.ok === undefined ? "checking…" : result.ok ? "OK" : "failed (no usable response)"}` +
				(result.checkedAt !== undefined ? ` · ${result.elapsed}ms · ${Math.max(0, Math.floor((Date.now() - result.checkedAt) / 1000))}s ago` : ""))];
	}
	function renderHealth(ctx: StatusCtx) {
		deps.renderTelemetry(ctx);
	}
	function clearHealth(ctx: StatusCtx) {
		checkGeneration++;
		clearTimeout(healthTimer);
		healthTimer = undefined;
		checkAbort?.abort();
		checkAbort = undefined;
		if (!health.size) return;
		health.clear();
		deps.renderTelemetry(ctx);
	}
	async function probeModels(ctx: StatusCtx, models: NonNullable<StatusCtx["model"]>[]) {
		if (checkAbort || deps.getMode() === "off" || !models.length) return;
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
				renderHealth(deps.getCurrentCtx() ?? ctx);
			}
		};
		try { await Promise.all([worker(), worker()]); }
		finally {
			if (checkAbort === controller) checkAbort = undefined;
			if (generation === checkGeneration && !controller.signal.aborted) {
				healthTimer = setTimeout(() => {
					healthTimer = undefined;
					const current = deps.getCurrentCtx();
					if (current) startHealth(current);
				}, 60_000);
				healthTimer.unref?.();
			}
		}
	}
	function startHealth(ctx: StatusCtx) {
		if (deps.getMode() === "off" || checkAbort || healthTimer) return;
		const all = ctx.modelRegistry?.getAll?.() ?? [];
		const models = [...new Map(all.filter((model) => HEALTH_PROVIDERS.includes(model.provider))
			.map((model) => [healthKey(model), model])).values()];
		const keys = new Set(models.map(healthKey));
		for (const key of health.keys()) if (!keys.has(key)) health.delete(key);
		void probeModels(ctx, models);
	}
	return { healthLines, clearHealth, probeModels, startHealth, isChecking: () => checkAbort !== undefined };
}
