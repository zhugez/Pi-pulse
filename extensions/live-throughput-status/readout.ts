export const CHARS_PER_TOKEN = 4;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** Provider usage counts: finite and strictly positive, else undefined. */
export function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: undefined;
}

/**
 * Characters carried by one streaming delta. Thinking and tool-call deltas
 * count too: those are generated tokens, so ignoring them would understate
 * reasoning-heavy and tool-calling turns.
 */
export function deltaChars(event: unknown): number {
	const streamEvent = asRecord(event);
	if (streamEvent === undefined) return 0;
	if (
		streamEvent.type !== "text_delta" &&
		streamEvent.type !== "thinking_delta" &&
		streamEvent.type !== "toolcall_delta"
	) {
		return 0;
	}
	return typeof streamEvent.delta === "string" ? streamEvent.delta.length : 0;
}

export function seconds(milliseconds: number): number {
	return Math.max(0, milliseconds) / 1000;
}

function rate(value: number, durationSeconds: number): string {
	return (value / Math.max(0.001, durationSeconds)).toFixed(1);
}

/** Compact token/rate magnitude: 842, 1.9k, 50k, 1.2M. */
export function compact(value: number): string {
	const magnitude = Math.abs(value);
	if (magnitude < 1000) return `${Math.round(value)}`;
	if (magnitude < 10_000) return `${(value / 1000).toFixed(1)}k`;
	if (magnitude < 1_000_000) return `${Math.round(value / 1000)}k`;
	return `${(value / 1_000_000).toFixed(1)}M`;
}

/** Relative freshness label for the `/throughput` readout. */
export function ageLabel(elapsedMs: number): string {
	if (!Number.isFinite(elapsedMs) || elapsedMs < 60_000) return "just now";
	const minutes = Math.floor(elapsedMs / 60_000);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

/** Footer text: the decode rate alone, prefixed with `~` while estimated. */
export function rateStatusText(
	tokensPerSecond: number,
	approximate: boolean,
): string {
	return `${approximate ? "~" : ""}${Math.max(0, tokensPerSecond).toFixed(1)} tok/s`;
}

/** Settled-measurement inputs derived from the provider's usage payload. */
export interface SettledMeasurement {
	/** Uncached input tokens; Pi normalizes `usage.input` to uncached input. */
	uncachedInputTokens?: number;
	cacheWriteTokens?: number;
	outputTokens?: number;
	/** Client-observed first-to-last output delta span, in seconds. */
	decodeSeconds?: number;
	streamedChars: number;
}

/** Tokens the model actually had to read up front (cache reads excluded). */
export function processedInputTokens(
	input: Pick<SettledMeasurement, "uncachedInputTokens" | "cacheWriteTokens">,
): number {
	return (input.uncachedInputTokens ?? 0) + (input.cacheWriteTokens ?? 0);
}

/**
 * Rate shown once a message settles: exact when the provider reported usage,
 * the chars/4 estimate when it streamed without usage, and nothing at all when
 * there was no client-timed decode window (e.g. a provider that buffers output
 * and emits no deltas).
 */
export function finalRateText(input: SettledMeasurement): string | undefined {
	const { outputTokens, decodeSeconds, streamedChars } = input;
	if (
		outputTokens !== undefined &&
		outputTokens > 1 &&
		decodeSeconds !== undefined &&
		decodeSeconds > 0
	) {
		// The first token defines the start boundary, so it is not part of the
		// decoded span; counting it would inflate short responses the most.
		return rateStatusText((outputTokens - 1) / decodeSeconds, false);
	}
	if (streamedChars > 0 && decodeSeconds !== undefined && decodeSeconds > 0) {
		return rateStatusText(streamedChars / CHARS_PER_TOKEN / decodeSeconds, true);
	}
	return undefined;
}

/** Snapshot of the last settled measurement, rendered by `/throughput`. */
export interface ThroughputRun {
	provider?: string;
	model?: string;
	ttftSeconds?: number;
	uncachedInputTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	outputTokens?: number;
	decodeSeconds?: number;
	streamedChars: number;
	at: number;
}

/** Detailed single-measurement readout for the `/throughput` command. */
export function runReadout(run: ThroughputRun | undefined, now: number): string {
	if (!run) return "No measurement yet — send a prompt first.";

	const lines = [
		`Live throughput — ${run.provider ?? "unknown"}${run.model ? ` • ${run.model}` : ""}`,
	];

	const prefill: string[] = [];
	if (run.ttftSeconds !== undefined) {
		prefill.push(`TTFT: ${run.ttftSeconds.toFixed(2)}s`);
	}
	const processed = processedInputTokens(run);
	if (processed > 0 && run.ttftSeconds !== undefined && run.ttftSeconds > 0) {
		prefill.push(`Input/TTFT: ~${compact(processed / run.ttftSeconds)} tok/s`);
	}
	lines.push(`• ${prefill.length > 0 ? prefill.join(" · ") : "TTFT: unavailable"}`);

	const uncached = run.uncachedInputTokens ?? 0;
	const cacheWrite = run.cacheWriteTokens ?? 0;
	const cacheRead = run.cacheReadTokens ?? 0;
	if (processed > 0 || cacheRead > 0) {
		const detail: string[] = [];
		if (uncached > 0) detail.push(`${compact(uncached)} uncached`);
		if (cacheWrite > 0) detail.push(`${compact(cacheWrite)} cache write`);
		const suffix: string[] = [];
		if (detail.length > 0) suffix.push(`(${detail.join(" + ")})`);
		if (cacheRead > 0) suffix.push(`· ${compact(cacheRead)} cache read`);
		lines.push(`• input: ${compact(processed)} tok ${suffix.join(" ")}`.trimEnd());
	}

	if (
		run.outputTokens !== undefined &&
		run.outputTokens > 1 &&
		run.decodeSeconds !== undefined &&
		run.decodeSeconds > 0
	) {
		lines.push(
			`• decode: ${rate(run.outputTokens - 1, run.decodeSeconds)} tok/s · ${run.outputTokens} tok over ${run.decodeSeconds.toFixed(2)}s`,
		);
	} else if (run.outputTokens !== undefined) {
		lines.push(`• decode: ${run.outputTokens} tok · rate unavailable`);
	} else if (run.streamedChars > 0 && run.decodeSeconds !== undefined && run.decodeSeconds > 0) {
		const estimatedTokens = run.streamedChars / CHARS_PER_TOKEN;
		lines.push(
			`• decode: ~${rate(estimatedTokens, run.decodeSeconds)} tok/s · ~${Math.round(estimatedTokens)} tok (chars/4 estimate)`,
		);
	} else {
		lines.push("• decode: no output tokens");
	}

	lines.push(`Measured ${ageLabel(now - run.at)}`);
	return lines.join("\n");
}
