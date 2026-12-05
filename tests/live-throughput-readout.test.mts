import assert from "node:assert/strict";
import test from "node:test";
import {
	ageLabel,
	compact,
	deltaChars,
	finalRateText,
	normalizePrefs,
	processedInputTokens,
	rateStatusText,
	runReadout,
} from "../extensions/live-throughput-status.ts";
import { START, harness, beginTurn, sendDelta, endTurn } from "./helpers/live-throughput-status.ts";

test("/throughput summarizes the last measurement with freshness", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await beginTurn(h);
	t.mock.timers.tick(1_240);
	await sendDelta(h, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	await endTurn(h, { input: 1_850, output: 842, cacheRead: 50_000, cacheWrite: 62 });

	await h.command("");
	const readout = h.lastNotification().text;
	assert.equal(h.lastNotification().level, "info");
	assert.match(readout, /^Live throughput — local-llm • qwen3-32b$/m);
	assert.match(readout, /• TTFT: 1\.24s · Input\/TTFT: ~1\.5k tok\/s/);
	assert.match(readout, /• input: 1\.9k tok \(1\.9k uncached \+ 62 cache write\) · 50k cache read/);
	assert.match(readout, /• decode: 841\.0 tok\/s · 842 tok over 1\.00s/);
	assert.match(readout, /Measured just now/);

	t.mock.timers.tick(120_000);
	await h.command("");
	assert.match(h.lastNotification().text, /Measured 2m ago/);
});

test("/throughput help and unknown subcommands notify without measuring", async (t) => {
	const h = harness(t);
	await h.fire("session_start");

	await h.command("help");
	assert.match(h.lastNotification().text, /Live throughput commands:/);

	await h.command("explode");
	assert.equal(h.lastNotification().level, "warning");
	assert.match(h.lastNotification().text, /Unknown subcommand "explode"/);
});

test("deltaChars counts text, thinking, and tool-call deltas only", () => {
	assert.equal(deltaChars({ type: "text_delta", delta: "abcd" }), 4);
	assert.equal(deltaChars({ type: "thinking_delta", delta: "ab" }), 2);
	assert.equal(deltaChars({ type: "toolcall_delta", delta: "a" }), 1);
	assert.equal(deltaChars({ type: "text_start", delta: "abcd" }), 0);
	assert.equal(deltaChars({ type: "text_delta", delta: 42 }), 0);
	assert.equal(deltaChars({ type: "text_delta" }), 0);
	assert.equal(deltaChars(undefined), 0);
	assert.equal(deltaChars("text_delta"), 0);
	assert.equal(deltaChars([{ type: "text_delta", delta: "x" }]), 0);
});

test("rateStatusText marks estimated rates with a tilde", () => {
	assert.equal(rateStatusText(42.05, true), "~42.0 tok/s");
	assert.equal(rateStatusText(39.84, false), "39.8 tok/s");
	assert.equal(rateStatusText(-5, false), "0.0 tok/s");
});

test("finalRateText prefers usage, then the estimate, then nothing", () => {
	assert.equal(
		finalRateText({ outputTokens: 842, decodeSeconds: 20, streamedChars: 3_400 }),
		"42.0 tok/s",
	);
	assert.equal(
		finalRateText({ outputTokens: 5, streamedChars: 400, decodeSeconds: 2 }),
		"2.0 tok/s",
	);
	assert.equal(
		finalRateText({ streamedChars: 400, decodeSeconds: 2 }),
		"~50.0 tok/s",
	);
	assert.equal(
		finalRateText({ outputTokens: 1, decodeSeconds: 0, streamedChars: 0 }),
		undefined,
	);
	assert.equal(finalRateText({ streamedChars: 0 }), undefined);
	assert.equal(
		processedInputTokens({ uncachedInputTokens: 10, cacheWriteTokens: 5 }),
		15,
	);
});

test("compact, ageLabel, normalizePrefs, and runReadout handle edge inputs", () => {
	assert.equal(compact(842), "842");
	assert.equal(compact(1_850), "1.9k");
	assert.equal(compact(50_000), "50k");
	assert.equal(compact(1_234_567), "1.2M");
	assert.equal(ageLabel(0), "just now");
	assert.equal(ageLabel(59_999), "just now");
	assert.equal(ageLabel(3_600_000), "1h ago");
	assert.equal(ageLabel(2 * 86_400_000), "2d ago");
	assert.deepEqual(normalizePrefs(undefined), { mode: "on" });
	assert.deepEqual(normalizePrefs({ mode: "off" }), { mode: "off" });
	assert.deepEqual(normalizePrefs("off"), { mode: "on" });
	assert.equal(
		runReadout(undefined, START),
		"No measurement yet — send a prompt first.",
	);
	assert.equal(
		runReadout(
			{ provider: "local-llm", model: "qwen3-32b", streamedChars: 0, at: START },
			START,
		),
		[
			"Live throughput — local-llm • qwen3-32b",
			"• TTFT: unavailable",
			"• decode: no output tokens",
			"Measured just now",
		].join("\n"),
	);
});
