import assert from "node:assert/strict";
import test from "node:test";
import { STATUS_KEY, harness, assistant, assertRateOnly, beginTurn, sendDelta, endTurn, streamTurn } from "./helpers/live-throughput-status.ts";

test("footer shows a live estimate, then the exact rate from usage", async (t) => {
	const h = harness(t);
	await h.fire("session_start", { reason: "startup" });
	// No placeholder: nothing is printed until a rate is measurable.
	assert.equal(h.text(), undefined);

	await beginTurn(h);
	assert.equal(h.text(), undefined);

	t.mock.timers.tick(1_240);
	await sendDelta(h, 400);
	// The first token defines the window start, so there is no rate yet.
	assert.equal(h.text(), undefined);

	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	// 800 chars / 4 = ~200 tokens over a 1.0s window, so the rate is estimated.
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");
	assert.equal(h.statuses.get(STATUS_KEY), "󱐋 tps: ~200.0 tok/s");

	await endTurn(h, { input: 1_850, output: 842, cacheRead: 0, cacheWrite: 0 });
	// 841 = 842 output tokens minus the first token that defines the boundary;
	// the tilde is gone because the provider reported usage.
	assert.equal(assertRateOnly(h.text()), "841.0 tok/s");
});

test("no rate is printed before a real decode window, and repaints are throttled", async (t) => {
	const h = harness(t);
	await beginTurn(h);

	t.mock.timers.tick(500);
	await sendDelta(h, 4_000);
	// 1000 estimated tokens in a 0ms window would otherwise render ~1000000.0.
	assert.equal(h.text(), undefined);

	t.mock.timers.tick(1_000);
	await sendDelta(h, 4_000);
	const shown = assertRateOnly(h.text());
	assert.equal(shown, "~2000.0 tok/s");

	t.mock.timers.tick(100);
	await sendDelta(h, 400);
	// < 200ms since the last write: the TUI is spared the repaint.
	assert.equal(h.text(), shown);

	t.mock.timers.tick(100);
	await sendDelta(h, 400);
	assert.notEqual(h.text(), shown);
	assert.equal(assertRateOnly(h.text()), "~1833.3 tok/s");
});

test("Input/TTFT excludes cache reads and includes cache writes (readout)", async (t) => {
	const cached = harness(t);
	await streamTurn(cached, t, { input: 0, output: 100, cacheRead: 50_000, cacheWrite: 0 });
	await cached.command("");
	// Everything the footer no longer shows is reported by /throughput instead.
	assert.doesNotMatch(cached.lastNotification().text, /Input\/TTFT/);
	assert.match(cached.lastNotification().text, /50k cache read/);

	const writing = harness(t);
	await streamTurn(writing, t, { input: 1_000, output: 100, cacheRead: 50_000, cacheWrite: 240 });
	await writing.command("");
	// (1000 uncached + 240 cache write) / 1.24s TTFT
	assert.match(writing.lastNotification().text, /Input\/TTFT: ~1\.0k tok\/s/);
});

test("providers without usage keep the chars/4 estimate in the footer", async (t) => {
	const h = harness(t);
	await streamTurn(h, t, {});
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");
});

test("a provider that streams no deltas leaves the last measured rate", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await streamTurn(h, t, { input: 1_850, output: 842 });
	assert.equal(assertRateOnly(h.text()), "841.0 tok/s");

	// Buffered turn: the provider emits no deltas, so no rate can be timed.
	await h.fire("before_provider_request", { payload: {} });
	await h.fire("message_start", { message: assistant });
	t.mock.timers.tick(3_000);
	await endTurn(h, { input: 300, output: 500 });
	assert.equal(h.text(), "841.0 tok/s");

	// The buffered turn's tokens are still reported by /throughput.
	await h.command("");
	assert.match(h.lastNotification().text, /• decode: 500 tok · rate unavailable/);
});

test("thinking and tool-call deltas count as generated output", async (t) => {
	const h = harness(t);
	await beginTurn(h);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400, "thinking_delta");
	assert.equal(h.text(), undefined);

	t.mock.timers.tick(1_000);
	await sendDelta(h, 400, "toolcall_delta");
	// Both delta kinds count: 800 chars / 4 = ~200 tokens over 1.0s.
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");
});

test("non-delta stream events and non-assistant messages are ignored", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await beginTurn(h);

	t.mock.timers.tick(1_000);
	await h.fire("message_update", {
		message: assistant,
		assistantMessageEvent: { type: "text_start", delta: "x".repeat(100) },
	});
	await h.fire("message_update", {
		message: assistant,
		assistantMessageEvent: { type: "text_delta", delta: 42 },
	});
	assert.equal(h.text(), undefined);

	await h.fire("message_start", { message: { role: "user" } });
	await h.fire("message_update", {
		message: { role: "user" },
		assistantMessageEvent: { type: "text_delta", delta: "x".repeat(400) },
	});
	await h.fire("message_end", { message: { role: "user", usage: { output: 12 } } });
	assert.equal(h.text(), undefined);
});

test("a finalization with nothing measured prints no placeholder", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await h.fire("message_end", { message: { ...assistant, usage: {} } });
	assert.equal(h.text(), undefined);
});
