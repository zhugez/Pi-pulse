import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { flush, harness } from "./helpers/subscription-usage-harness.ts";

test("configured codex-lb provider uses its own URL/auth and default refresh stays active-only", async (t) => {
	const h = harness(t, "bars", ["macmini-codex"]);
	const model = { provider: "macmini-codex", id: "gpt-6-astra", baseUrl: "http://macmini:2455/v1" };
	h.ctx.model = model as typeof h.ctx.model;
	const auth = t.mock.fn(async () => ({ ok: true, apiKey: "lb-test-key", headers: { "X-Proxy": "test" } }));
	h.ctx.modelRegistry = { getAll: () => [model], getApiKeyAndHeaders: auth } as unknown as typeof h.ctx.modelRegistry;
	const http = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
		limits: [
			{ limit_type: "credits", limit_window: "5h", max_value: 900, current_value: 83, reset_at: "2027-01-01T00:00:00Z" },
			{ limit_type: "credits", limit_window: "7d", max_value: 30240, current_value: 2873 },
		], account_pool_usage: { primary: 90.75, secondary: 90.5 },
	})));
	const notify = t.mock.method(h.ctx.ui, "notify");
	await h.event("session_start");
	await h.commands.get("usage")!.handler("refresh", h.ctx);
	assert.equal(String(http.mock.calls.at(-1)!.arguments[0]), "http://macmini:2455/v1/usage");
	const options = http.mock.calls.at(-1)!.arguments[1];
	assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer lb-test-key");
	assert.equal(new Headers(options?.headers).get("X-Proxy"), "test");
	assert.equal(options?.redirect, "error");
	assert.match(h.statuses.get("macmini-codex")!, /Pool 5h used:.*9\.3%.*Pool W used:.*9\.5%.*Limit 5h used:.*9\.2%/);
	assert.match(notify.mock.calls.at(-1)!.arguments[0], /Usage refreshed for macmini-codex/);
	assert.match(h.statuses.get("macmini-codex")!, /^○ 󰘨 usage: /);
	assert.equal(h.fetch.mock.callCount(), 0);
	assert.equal(h.providerFetches.antigravity.mock.callCount(), 0);
	assert.equal(h.watch.mock.callCount(), 0);
	await h.commands.get("usage")!.handler("toggle percent", h.ctx);
	const write = t.mock.method(fs.promises, "writeFile", async (_path: unknown, data: unknown) => {
		assert.deepEqual(JSON.parse(String(data)), { mode: "off", codexLbProviders: ["macmini-codex"] });
	});
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	assert.equal(write.mock.callCount(), 1);
	write.mock.restore();
	await h.commands.get("usage")!.handler("toggle bars", h.ctx);
	h.ctx.model = { provider: "openai-codex", id: "gpt-5" } as typeof h.ctx.model;
	await h.event("model_select");
	assert.equal(h.statuses.get("macmini-codex"), undefined);
	assert.equal(h.fetch.mock.callCount(), 1);
});

test("unknown active provider is not probed and default refresh does not query saved accounts", async (t) => {
	const h = harness(t);
	h.ctx.model = { provider: "custom-not-opted-in", id: "gpt" } as typeof h.ctx.model;
	const notify = t.mock.method(h.ctx.ui, "notify");
	const http = t.mock.method(globalThis, "fetch", async () => { throw new Error("must not fetch"); });
	await h.event("session_start");
	await h.commands.get("usage")!.handler("refresh", h.ctx);
	assert.match(notify.mock.calls.at(-1)!.arguments[0], /not configured.*custom-not-opted-in/);
	assert.equal(http.mock.callCount(), 0);
	for (const fetch of Object.values(h.providerFetches)) assert.equal(fetch.mock.callCount(), 0);
});

test("refresh notices expose failure details and clear them after recovery", async (t) => {
	const h = harness(t);
	const notify = t.mock.method(h.ctx.ui, "notify");
	h.fetch.mock.mockImplementation(async () => { throw new Error("HTTP 401: token_revoked; use /login for openai-codex"); });
	await h.event("session_start");
	for (const target of ["active", "all"]) {
		await h.commands.get("usage")!.handler(`refresh ${target}`, h.ctx);
		assert.match(notify.mock.calls.at(-1)!.arguments[0], /token_revoked; use \/login for openai-codex/);
	}
	h.fetch.mock.mockImplementation(async () => ({ windows: { "5h": 12 } }));
	await h.commands.get("usage")!.handler("refresh active", h.ctx);
	assert.equal(notify.mock.calls.at(-1)!.arguments[0], "Usage refreshed for openai-codex");
});

test("usage watcher starts only with a session and shutdown removes only its listener", async (t) => {
	const h = harness(t);
	assert.equal(h.watch.mock.callCount(), 0);
	await h.event("session_start");
	assert.equal(h.watch.mock.callCount(), 1);
	await h.event("session_shutdown");
	const args = h.unwatch.mock.calls[0].arguments;
	assert.equal(args[1], h.watchListener);
});

test("scheduled retries recover after failure while event pokes respect backoff", async (t) => {
	const h = harness(t);
	let attempts = 0;
	h.fetch.mock.mockImplementation(async () => {
		if (++attempts <= 2) throw new Error("temporary outage");
		return { windows: { "5h": 12 } };
	});
	await h.event("session_start");
	assert.equal(attempts, 1);
	await h.event("agent_settled");
	assert.equal(attempts, 1);
	t.mock.timers.tick(20_000);
	await flush();
	assert.equal(attempts, 2);
	t.mock.timers.tick(40_000);
	await flush();
	assert.equal(attempts, 3);
	assert.match(h.statuses.get("openai-codex")!, /12%/);
});

test("manual refresh while hidden does not fetch, render, or start polling", async (t) => {
	const h = harness(t, "off");
	await h.event("session_start");
	await h.commands.get("usage")!.handler("refresh", h.ctx);
	await flush();
	assert.equal(h.fetch.mock.callCount(), 0);
	assert.equal(h.statuses.size, 0);
	t.mock.timers.tick(600_000);
	await flush();
	assert.equal(h.fetch.mock.callCount(), 0);
});

test("hiding usage discards an outstanding provider result", async (t) => {
	const h = harness(t);
	let finish!: (data: { windows: Record<string, number> }) => void;
	h.fetch.mock.mockImplementation(() => new Promise<{ windows: Record<string, number> }>((resolve) => { finish = resolve; }));
	await h.event("session_start");
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	finish({ windows: { "5h": 12 } });
	await flush();
	assert.equal(h.statuses.get("openai-codex"), undefined);
	t.mock.timers.tick(600_000);
	await flush();
	assert.equal(h.fetch.mock.callCount(), 1);
});

test("disk sync cannot restore polling after shutdown during a cache read", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	let finish!: (data: string) => void;
	t.mock.method(fs.promises, "readFile", () => new Promise<string>((resolve) => { finish = resolve; }));
	h.watchListener({ mtimeMs: 2 } as fs.Stats, { mtimeMs: 1 } as fs.Stats);
	t.mock.timers.tick(100);
	await flush();
	await h.event("session_shutdown");
	finish(JSON.stringify({ "openai-codex": {
		data: { windows: { "5h": 99 } }, fetchedAt: Date.now() + 1,
	} }));
	await flush();
	assert.equal(h.statuses.get("openai-codex"), undefined);
	t.mock.timers.tick(600_000);
	await flush();
	assert.equal(h.fetch.mock.callCount(), 1);
});

test("event pokes arriving during retry backoff do not postpone the retry deadline", async (t) => {
	const h = harness(t);
	let attempts = 0;
	h.fetch.mock.mockImplementation(async () => {
		if (++attempts === 1) throw new Error("outage");
		return { windows: { "5h": 50 } };
	});

	await h.event("session_start");
	assert.equal(attempts, 1);

	// Poke halfway through the 20s backoff (at 10s)
	t.mock.timers.tick(10_000);
	await h.event("agent_settled");
	assert.equal(attempts, 1);

	// Advance the remaining 10s to reach the original 20s deadline
	t.mock.timers.tick(10_000);
	await flush();
	// The retry must fire at the original 20s deadline, NOT postponed to 30s!
	assert.equal(attempts, 2);
	assert.match(h.statuses.get("openai-codex")!, /50%/);
});

test("toggling usage off aborts active fetch via signal", async (t) => {
	const h = harness(t);
	let receivedSignal: AbortSignal | undefined;
	h.fetch.mock.mockImplementation(async (signal?: AbortSignal) => {
		receivedSignal = signal;
		return new Promise<{ windows: Record<string, number> }>((_, reject) => {
			signal?.addEventListener("abort", () => reject(new Error("aborted")));
		});
	});

	await h.event("session_start");
	assert.ok(receivedSignal);
	assert.equal(receivedSignal.aborted, false);

	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	await flush();
	assert.equal(receivedSignal.aborted, true);
});
