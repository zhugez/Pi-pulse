import assert from "node:assert/strict";
import test from "node:test";
import { STATUS_KEY, harness, assertRateOnly, beginTurn, sendDelta, endTurn, streamTurn } from "./helpers/live-throughput-status.ts";

test("toggle off clears the line, stops measuring, and persists the choice", async (t) => {
	const h = harness(t);
	await h.fire("session_start", { reason: "startup" });
	await beginTurn(h);
	t.mock.timers.tick(1_240);
	await sendDelta(h, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");

	await h.command("toggle off");
	assert.equal(h.text(), undefined);
	assert.equal(h.prefWrites.length, 1);
	assert.match(String(h.prefWrites[0].path), /live-throughput-prefs\.json$/);
	assert.deepEqual(JSON.parse(String(h.prefWrites[0].data)), { mode: "off" });
	assert.match(h.lastNotification().text, /hidden/);

	// Disabled: no timing, no footer writes at all.
	await sendDelta(h, 4_000);
	await endTurn(h, { input: 1_000, output: 500 });
	assert.equal(h.text(), undefined);
	assert.equal(h.statuses.size, 1); // only the earlier "off" clear

	await h.command("toggle on");
	assert.equal(h.text(), undefined);
	assert.deepEqual(JSON.parse(String(h.prefWrites[1].data)), { mode: "on" });

	// Re-enabled: the next turn measures again.
	await beginTurn(h);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");
});

test("toggle accepts explicit modes and rejects unknown ones", async (t) => {
	const h = harness(t);
	await h.fire("session_start");

	await h.command("toggle bogus");
	assert.equal(h.lastNotification().level, "warning");
	assert.match(h.lastNotification().text, /Unknown mode/);
	assert.equal(h.prefWrites.length, 0);

	await h.command("toggle off");
	await h.command("toggle off");
	assert.equal(h.prefWrites.length, 2);
	// Idempotent: an explicit mode is applied even when already active.
	assert.equal(h.text(), undefined);
});

test("persisted prefs hide or restore the footer at session start", async (t) => {
	const hidden = harness(t, { prefs: { mode: "off" } });
	await hidden.fire("session_start");
	await beginTurn(hidden);
	t.mock.timers.tick(1_000);
	await sendDelta(hidden, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(hidden, 400);
	assert.equal(hidden.statuses.size, 0);

	await hidden.command("");
	assert.match(hidden.lastNotification().text, /No measurement yet/);
	assert.match(hidden.lastNotification().text, /Footer hidden/);

	const shown = harness(t, { prefs: { mode: "on" } });
	await shown.fire("session_start");
	await streamTurn(shown, t, {});
	assert.equal(assertRateOnly(shown.text()), "~200.0 tok/s");
});

test("malformed or unknown prefs fall back to a visible footer", async (t) => {
	const malformed = harness(t, { rawPrefs: "{not json" });
	await malformed.fire("session_start");
	await streamTurn(malformed, t, {});
	assert.equal(assertRateOnly(malformed.text()), "~200.0 tok/s");

	const unknown = harness(t, { prefs: { mode: "sometimes" } });
	await unknown.fire("session_start");
	await streamTurn(unknown, t, {});
	assert.equal(assertRateOnly(unknown.text()), "~200.0 tok/s");
});

test("sessions without a UI never write status", async (t) => {
	const h = harness(t, { hasUI: false });
	await h.fire("session_start");
	await streamTurn(h, t, { input: 10, output: 20 });
	await h.command("toggle off");
	assert.equal(h.statuses.size, 0);
});

test("model switches drop the stale rate and measure anew", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await streamTurn(h, t, {});
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");

	await h.fire("model_select", { source: "cycle" });
	assert.equal(h.text(), undefined);

	// The next turn measures from its own request hook, not the previous one.
	t.mock.timers.tick(5_000);
	await beginTurn(h);
	t.mock.timers.tick(750);
	await sendDelta(h, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	assert.equal(assertRateOnly(h.text()), "~200.0 tok/s");
	await endTurn(h, {});


	await h.command("");
	assert.match(h.lastNotification().text, /• TTFT: 0\.75s/);
});

test("session shutdown clears the footer", async (t) => {
	const h = harness(t);
	await h.fire("session_start");
	await streamTurn(h, t, {});
	await h.fire("session_shutdown", { reason: "quit" });
	assert.deepEqual(h.statuses.get(STATUS_KEY), undefined);
});
