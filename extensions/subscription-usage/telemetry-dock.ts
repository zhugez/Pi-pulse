import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { StatusCtx, UsageMode } from "./core.ts";
import { asRecord } from "./data.ts";
import { safeModel } from "./session-state.ts";
import { renderModelHealth, renderTelemetryDock } from "./telemetry.ts";
import type { ModelHealth, SessionTelemetry } from "./telemetry.ts";

export type TelemetryDockDeps = Readonly<{
	pi: ExtensionAPI;
	health: Map<string, ModelHealth>;
	getMode: () => UsageMode;
	getCurrentCtx: () => StatusCtx | undefined;
}>;

export function createTelemetryDock(deps: TelemetryDockDeps) {
	const { pi, health } = deps;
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
	function renderTelemetry(ctx: StatusCtx | undefined = deps.getCurrentCtx()): void {
		if (!ctx) return;
		const ui = ctx.ui;
		const scope = telemetryScope(ctx);
		const state: SessionTelemetry = {
			compact: compactTelemetry?.scope === scope ? compactTelemetry.data : undefined,
			fast: fastTelemetry?.scope === scope ? fastTelemetry.data : undefined,
		};
		try {
			if (deps.getMode() === "off" || (!health.size && !state.compact && !state.fast)) {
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
				render: (width: number) => deps.getMode() !== "off" ? renderTelemetryDock(health, theme, width, state) : [],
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
	return {
		renderTelemetry,
		subscribeTelemetry,
		unsubscribeTelemetry: () => unsubscribeTelemetry?.(),
		clearTelemetryData: () => {
			compactTelemetry = undefined;
			fastTelemetry = undefined;
		},
	};
}
