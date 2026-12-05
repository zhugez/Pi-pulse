/**
 * Live throughput status extension.
 *
 * Adds a model-neutral streaming-throughput line to Pi's footer status area,
 * directly below the model/thinking indicator and the subscription-usage line:
 *
 *   󱐋 tps: ~42.1 tok/s        ← during a stream (characters / 4 estimate)
 *   󱐋 tps: 39.8 tok/s         ← once the message settles (reported output tokens)
 *
 * The footer carries one number only: decode throughput. Live TPS is a
 * `characters / 4` estimate — hence the `~` — because most providers do not
 * report a cumulative token count on every stream chunk. The `~` disappears
 * when the provider reports token usage on `message_end`: the reported
 * output-token count is then spread over the client-observed first-to-last
 * delta interval, with the first token excluded because it defines the start
 * boundary. A provider that streams no deltas, or reports no usage, has no
 * rate to show and simply leaves the most recent one in place.
 *
 * Everything else lives in `/throughput` instead of the footer: TTFT (from
 * Pi's `before_provider_request` hook to the first observed output delta), the
 * uncached/cached input split, and the decode window. TTFT also contains
 * network, queue, scheduling, and stream-start overhead, so the `Input/TTFT`
 * estimate it feeds is a client-side prompt-rate comparison, not authoritative
 * server prefill throughput; cache reads are excluded because the model never
 * re-read them.
 *
 * Everything is derived from the standard assistant-stream events, so no
 * provider id, model id, or server log is referenced anywhere. `/throughput`
 * shows the last measurement, `/throughput toggle [on|off]` hides or reveals
 * the line, and the choice persists in
 * ~/.pi/agent/live-throughput-prefs.json.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CHARS_PER_TOKEN, type ThroughputRun, asRecord, deltaChars, finalRateText, positiveNumber, rateStatusText, runReadout, seconds } from "./live-throughput-status/readout.ts";

export { ageLabel, compact, deltaChars, finalRateText, positiveNumber, processedInputTokens, rateStatusText, runReadout } from "./live-throughput-status/readout.ts";
export type { SettledMeasurement, ThroughputRun } from "./live-throughput-status/readout.ts";

const STATUS_KEY = "live-throughput";
const LABEL = "\u{f140b}";
const UPDATE_INTERVAL_MS = 200;
/**
 * A live rate needs a real decode window: the first delta arrives with zero
 * elapsed stream time, and dividing by the sub-millisecond floor would print a
 * six-digit TPS. Until this much stream time has passed, the previous rate (or
 * nothing, in a fresh session) stays on the footer.
 */
const MIN_LIVE_RATE_SECONDS = UPDATE_INTERVAL_MS / 1000;

const PREFS_PATH = path.join(
	os.homedir(),
	".pi",
	"agent",
	"live-throughput-prefs.json",
);

export type ThroughputMode = "on" | "off";

export const THROUGHPUT_MODES: readonly ThroughputMode[] = ["on", "off"];

export interface ThroughputPrefs {
	mode: ThroughputMode;
}

const DEFAULT_PREFS: ThroughputPrefs = { mode: "on" };

export function normalizeThroughputMode(
	value: unknown,
): ThroughputMode | undefined {
	return typeof value === "string" &&
		(THROUGHPUT_MODES as readonly string[]).includes(value)
		? (value as ThroughputMode)
		: undefined;
}

/** Decode persisted prefs defensively; anything unknown falls back to "on". */
export function normalizePrefs(raw: unknown): ThroughputPrefs {
	const mode = normalizeThroughputMode(asRecord(raw)?.mode);
	return { mode: mode ?? DEFAULT_PREFS.mode };
}

function loadPrefs(): ThroughputPrefs {
	try {
		return normalizePrefs(
			JSON.parse(fs.readFileSync(PREFS_PATH, "utf8")) as unknown,
		);
	} catch {
		return { ...DEFAULT_PREFS };
	}
}

async function savePrefs(prefs: ThroughputPrefs): Promise<void> {
	try {
		await fs.promises.mkdir(path.dirname(PREFS_PATH), { recursive: true });
		await fs.promises.writeFile(
			PREFS_PATH,
			`${JSON.stringify(prefs, null, 2)}\n`,
			"utf8",
		);
	} catch (error) {
		console.error("[live-throughput] failed to save prefs:", error);
	}
}

/** Minimal UI surface shared by event and command contexts. */
interface StatusCtx {
	hasUI?: boolean;
	ui: {
		setStatus(key: string, text: string | undefined): void;
		theme?: { fg(color: string, text: string): string };
	};
}

function formatStatus(ui: StatusCtx["ui"], text: string): string {
	try {
		const fg = (color: string, value: string) => ui.theme?.fg(color, value) ?? value;
		return `${fg("accent", LABEL)} ${fg("muted", "tps: ")}${fg("text", text)}`;
	} catch {
		return `${LABEL} tps: ${text}`;
	}
}

/** Active model label, read defensively: it is display-only metadata. */
function modelLabel(ctx: ExtensionContext): { provider?: string; model?: string } {
	const model = asRecord(ctx.model);
	return {
		provider: typeof model?.provider === "string" ? model.provider : undefined,
		model: typeof model?.id === "string" ? model.id : undefined,
	};
}

export default function registerLiveThroughput(pi: ExtensionAPI): void {
	let mode: ThroughputMode = loadPrefs().mode;

	// Per-message measurement state.
	let requestStartedAt: number | undefined;
	let firstOutputAt: number | undefined;
	let lastOutputAt: number | undefined;
	let ttftSeconds: number | undefined;
	let streamedChars = 0;
	let lastDisplayAt = 0;
	let startedLabel: { provider?: string; model?: string } = {};
	let lastRun: ThroughputRun | undefined;

	function enabled(): boolean {
		return mode === "on";
	}

	function render(ctx: StatusCtx, text: string | undefined): void {
		// Print/JSON modes have no UI: setStatus is a no-op there.
		if (ctx.hasUI === false) return;
		try {
			ctx.ui.setStatus(
				STATUS_KEY,
				text === undefined ? undefined : formatStatus(ctx.ui, text),
			);
		} catch {
			// The session can be replaced between an event and this write.
		}
	}

	function resetMeasurement(): void {
		firstOutputAt = undefined;
		lastOutputAt = undefined;
		ttftSeconds = undefined;
		streamedChars = 0;
		lastDisplayAt = 0;
	}

	function clearMeasurement(): void {
		resetMeasurement();
		requestStartedAt = undefined;
		startedLabel = {};
	}

	pi.on("session_start", async (_event, ctx) => {
		clearMeasurement();
		lastRun = undefined;
		// Clear any line left by an earlier session; while hidden, write nothing.
		if (enabled()) render(ctx, undefined);
	});

	pi.on("model_select", async (_event, ctx) => {
		// A different model has different throughput; drop the stale rate.
		clearMeasurement();
		if (enabled()) render(ctx, undefined);
	});

	// Fires immediately before Pi sends a provider payload. This handler
	// observes time only and deliberately returns no payload rewrite.
	pi.on("before_provider_request", async (_event, _ctx) => {
		if (!enabled()) return;
		requestStartedAt = Date.now();
	});

	pi.on("message_start", async (event, ctx) => {
		if (!enabled()) return;
		if (event.message.role !== "assistant") return;
		// Keep `requestStartedAt`: the request hook that opened this turn is the
		// real TTFT start. The fallback covers providers that do not emit it.
		resetMeasurement();
		startedLabel = modelLabel(ctx);
		requestStartedAt ??= Date.now();
		// Deliberately no placeholder line: the footer keeps showing the previous
		// rate until a fresh one is measurable.
	});

	pi.on("message_update", async (event, ctx) => {
		if (!enabled()) return;
		if (event.message.role !== "assistant") return;
		const chars = deltaChars(event.assistantMessageEvent);
		if (chars <= 0) return;

		const now = Date.now();
		if (firstOutputAt === undefined) {
			firstOutputAt = now;
			ttftSeconds = seconds(now - (requestStartedAt ?? now));
		}
		lastOutputAt = now;
		streamedChars += chars;

		// No rate is meaningful before a real decode window exists, and chunks
		// arrive far faster than the TUI needs to repaint; both guards keep the
		// footer to one honest write per window.
		const decodeSeconds = seconds(now - firstOutputAt);
		if (decodeSeconds < MIN_LIVE_RATE_SECONDS) return;
		if (now - lastDisplayAt < UPDATE_INTERVAL_MS) return;
		lastDisplayAt = now;
		render(ctx, rateStatusText(streamedChars / CHARS_PER_TOKEN / decodeSeconds, true));
	});

	pi.on("message_end", async (event, ctx) => {
		if (!enabled()) return;
		if (event.message.role !== "assistant") return;

		const usage = asRecord(asRecord(event.message)?.usage);
		const uncachedInputTokens = positiveNumber(usage?.input);
		// Pi normalizes usage.input to uncached input, so cache writes are the
		// only other tokens the model had to process up front.
		const cacheWriteTokens = positiveNumber(usage?.cacheWrite) ?? 0;
		const cacheReadTokens = positiveNumber(usage?.cacheRead);
		const outputTokens = positiveNumber(usage?.output);

		const observedTtft = ttftSeconds;
		const decodeSeconds =
			firstOutputAt !== undefined && lastOutputAt !== undefined
				? seconds(lastOutputAt - firstOutputAt)
				: undefined;

		// A message Pi finalized without any observed stream or usage (for
		// example a restored transcript entry) measured nothing; keep the
		// previous line rather than replacing it with an empty one.
		if (
			observedTtft === undefined &&
			outputTokens === undefined &&
			streamedChars === 0
		) {
			return;
		}

		const rateText = finalRateText({
			uncachedInputTokens,
			cacheWriteTokens,
			outputTokens,
			decodeSeconds,
			streamedChars,
		});
		// A provider that streamed no deltas (or reported no usage) has no rate to
		// show; the previous line stands rather than flickering away.
		if (rateText !== undefined) render(ctx, rateText);
		lastRun = {
			...startedLabel,
			ttftSeconds: observedTtft,
			uncachedInputTokens,
			cacheReadTokens,
			cacheWriteTokens,
			outputTokens,
			decodeSeconds,
			streamedChars,
			at: Date.now(),
		};
		requestStartedAt = undefined;
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		clearMeasurement();
		if (enabled()) render(ctx, undefined);
	});

	async function handleToggle(
		rest: string,
		ctx: ExtensionCommandContext,
	): Promise<void> {
		const arg = rest.trim().toLowerCase();
		let next: ThroughputMode;
		if (arg) {
			const parsed = normalizeThroughputMode(arg);
			if (!parsed) {
				ctx.ui.notify(
					`Unknown mode "${rest.trim()}". Options: ${THROUGHPUT_MODES.join(", ")}`,
					"warning",
				);
				return;
			}
			next = parsed;
		} else {
			next = mode === "on" ? "off" : "on";
		}

		mode = next;
		await savePrefs({ mode });

		if (next === "off") {
			clearMeasurement();
			render(ctx, undefined);
			ctx.ui.notify(
				"Live throughput hidden (/throughput toggle on restores it)",
				"info",
			);
			return;
		}
		ctx.ui.notify("Live throughput shown", "info");
	}

	pi.registerCommand("throughput", {
		description: "Show streaming throughput (/throughput | toggle [on|off] | help)",
		getArgumentCompletions: (prefix) => {
			const trimmed = prefix.trimStart();
			const spaceIndex = trimmed.indexOf(" ");
			if (spaceIndex === -1) {
				const subcommands = [
					{ value: "toggle", label: "toggle", description: "Toggle the footer throughput line" },
					{ value: "help", label: "help", description: "Show throughput help" },
				];
				const filtered = subcommands.filter((sub) =>
					sub.value.startsWith(trimmed.toLowerCase()),
				);
				return filtered.length > 0 ? filtered : null;
			}
			const sub = trimmed.slice(0, spaceIndex).toLowerCase();
			const rest = trimmed.slice(spaceIndex + 1).trimStart().toLowerCase();
			if (sub === "toggle") {
				const modes = THROUGHPUT_MODES.map((m) => ({
					value: `toggle ${m}`,
					label: `toggle ${m}`,
					description: `Set the footer throughput line ${m}`,
				}));
				const filtered = modes.filter((item) => item.value.startsWith(`toggle ${rest}`));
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
					await handleToggle(rest, ctx);
					return;
				case "help":
					ctx.ui.notify(
						[
							"Live throughput commands:",
							"• /throughput — last measurement details",
							"• /throughput toggle [on|off] — show or hide the footer line",
						].join("\n"),
						"info",
					);
					return;
				default:
					ctx.ui.notify(
						`Unknown subcommand "${sub}". Usage: /throughput | toggle [on|off] | help`,
						"warning",
					);
					return;
			}

			const hidden =
				mode === "off"
					? "\n(Footer hidden — /throughput toggle on to show it)"
					: "";
			ctx.ui.notify(runReadout(lastRun, Date.now()) + hidden, "info");
		},
	});
}
