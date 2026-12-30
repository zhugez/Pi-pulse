import assert from "node:assert/strict";
import test from "node:test";
import { type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { flush, harness } from "./helpers/subscription-usage-harness.ts";

test("manual model check renders inference result across model switches", async (t) => {
	const h = harness(t);
	h.ctx.model = { provider: "museapi", id: "test" } as typeof h.ctx.model;
	let succeed = true;
	const stream = t.mock.fn((_model: unknown, context: unknown, options: { maxTokens: number }) => {
		assert.equal(options.maxTokens, 64);
		assert.deepEqual((context as { messages: { content: string }[] }).messages.map((m) => m.content), ["Reply OK."]);
		return { result: async () => ({ stopReason: succeed ? "stop" : "error", content: [{ type: "text", text: "OK" }] }) };
	});
	h.ctx.modelRegistry = { streamSimple: stream } as unknown as typeof h.ctx.modelRegistry;
	const notify = t.mock.method(h.ctx.ui, "notify");
	await h.event("session_start");
	assert.equal(stream.mock.callCount(), 0);
	await h.commands.get("usage")!.handler("check", h.ctx);
	assert.match(h.statuses.get("usage-model-health")!, /muse\/test ✓/);
	await h.commands.get("usage")!.handler("", h.ctx);
	assert.match(notify.mock.calls.at(-1)!.arguments[0], /museapi\/test: OK/);
	succeed = false;
	await h.commands.get("usage")!.handler("check", h.ctx);
	assert.match(h.statuses.get("usage-model-health")!, /test !/);
	await h.event("model_select");
	assert.match(h.statuses.get("usage-model-health")!, /test !/);
});

test("automatic checks poll every health provider without a command and survive model switches", async (t) => {
	const h = harness(t);
	const models = [{ provider: "museapi", id: "one" }, { provider: "xingchiapi", id: "two" }, { provider: "meoai", id: "z-ai/glm-5.3-flash" }];
	const stream = t.mock.fn(() => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "OK" }] }) }));
	h.ctx.modelRegistry = { getAll: () => [...models, models[0], { provider: "hms", id: "skip" }], streamSimple: stream } as unknown as typeof h.ctx.modelRegistry;
	const notify = t.mock.method(h.ctx.ui, "notify");
	await h.event("session_start");
	assert.equal(stream.mock.callCount(), 3);
	assert.match(h.statuses.get("usage-model-health")!, /muse\/one ✓.*xingchi\/two ✓.*meoai\/GLM ✓/);
	assert.equal(notify.mock.callCount(), 0);
	await h.event("model_select");
	assert.equal(stream.mock.callCount(), 3);
	t.mock.timers.tick(60_000);
	await flush();
	assert.equal(stream.mock.callCount(), 6);
	await h.commands.get("usage")!.handler("", h.ctx);
	assert.match(notify.mock.calls.at(-1)!.arguments[0], /xingchiapi\/two: OK/);
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	t.mock.timers.tick(120_000);
	await flush();
	assert.equal(stream.mock.callCount(), 6);
	assert.equal(h.statuses.get("usage-model-health"), undefined);
	await h.commands.get("usage")!.handler("toggle percent", h.ctx);
	await flush();
	assert.equal(stream.mock.callCount(), 9);
});

test("health widget stays compact, reflows and clears on hide", async (t) => {
	const h = harness(t);
	let widget: Component | undefined;
	Object.assign(h.ctx.ui, { setWidget(key: string, factory: Parameters<ExtensionContext["ui"]["setWidget"]>[1]) {
		if (key === "usage-model-health") widget = typeof factory === "function" ? factory({} as never, h.ctx.ui.theme) : undefined;
	} });
	h.ctx.modelRegistry = {
		getAll: () => [{ provider: "museapi", id: "muse-spark-1.3" }, { provider: "xingchiapi", id: "gpt-6.1-sol" }],
		streamSimple: () => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "OK" }] }) }),
	} as unknown as typeof h.ctx.modelRegistry;
	await h.event("session_start");
	assert.ok(widget);
	assert.equal(widget.render(120).length, 1);
	assert.doesNotMatch(widget.render(120).join(""), /may use credits|models|ago|Model checks/);
	for (const width of [40, 10, 1]) assert.ok(widget.render(width).every((line) => visibleWidth(line) <= width));
	h.ctx.ui.theme.fg = (_color: string, text: string) => `\x1b[32m${text}\x1b[0m`;
	widget.invalidate();
	assert.ok(widget.render(120).join("").includes("\x1b"));
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	assert.equal(widget, undefined);
});

test("automatic checks time out, do not overlap, and stop on shutdown", async (t) => {
	const h = harness(t);
	const signals: AbortSignal[] = [];
	const stream = t.mock.fn((_m: unknown, _c: unknown, options: { signal: AbortSignal }) => {
		signals.push(options.signal);
		return { result: () => new Promise(() => {}) };
	});
	h.ctx.modelRegistry = { getAll: () => [{ provider: "museapi", id: "one" }], streamSimple: stream } as unknown as typeof h.ctx.modelRegistry;
	await h.event("session_start");
	await h.commands.get("usage")!.handler("check", h.ctx);
	assert.equal(stream.mock.callCount(), 1);
	t.mock.timers.tick(30_000);
	await flush();
	assert.equal(signals[0].aborted, true);
	assert.match(h.statuses.get("usage-model-health")!, /one !/);
	t.mock.timers.tick(60_000);
	await flush();
	assert.equal(stream.mock.callCount(), 2);
	await h.event("session_shutdown");
	assert.equal(signals[1].aborted, true);
	t.mock.timers.tick(120_000);
	await flush();
	assert.equal(stream.mock.callCount(), 2);
	assert.equal(h.statuses.get("usage-model-health"), undefined);
});

test("off cancels queued models and an old sweep cannot overwrite a restored sweep", async (t) => {
	const h = harness(t);
	const finish: (() => void)[] = [];
	const signals: AbortSignal[] = [];
	const stream = t.mock.fn((_m: unknown, _c: unknown, options: { signal: AbortSignal }) => {
		signals.push(options.signal);
		return { result: () => new Promise((resolve) => { finish.push(() => resolve({ stopReason: "stop", content: [{ type: "text", text: "OK" }] })); }) };
	});
	h.ctx.modelRegistry = { getAll: () => ["one", "two", "three"].map((id) => ({ provider: "museapi", id })), streamSimple: stream } as unknown as typeof h.ctx.modelRegistry;
	await h.event("session_start");
	assert.equal(stream.mock.callCount(), 2);
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	await flush();
	assert.ok(signals.slice(0, 2).every((signal) => signal.aborted));
	assert.equal(stream.mock.callCount(), 2);
	await h.commands.get("usage")!.handler("toggle bars", h.ctx);
	await flush();
	assert.equal(stream.mock.callCount(), 4);
	finish[0](); finish[1]();
	await flush();
	assert.equal(stream.mock.callCount(), 4);
	assert.doesNotMatch(h.statuses.get("usage-model-health")!, /✓/);
	await h.event("session_shutdown");
	assert.ok(signals.every((signal) => signal.aborted));
	assert.equal(stream.mock.callCount(), 4);
});

test("model checks reject unsupported providers and discard cancelled results", async (t) => {
	const h = harness(t);
	await h.commands.get("usage")!.handler("check", h.ctx);
	assert.equal(h.statuses.get("usage-model-health"), undefined);
	h.ctx.model = { provider: "xingchiapi", id: "test" } as typeof h.ctx.model;
	let finish!: () => void;
	let signal!: AbortSignal;
	h.ctx.modelRegistry = { streamSimple: (_m: unknown, _c: unknown, options: { signal: AbortSignal }) => {
		signal = options.signal;
		return { result: () => new Promise((resolve) => { finish = () => resolve({ stopReason: "stop", content: [{ type: "text", text: "OK" }] }); }) };
	} } as unknown as typeof h.ctx.modelRegistry;
	const pending = h.commands.get("usage")!.handler("check", h.ctx);
	await h.event("session_shutdown");
	assert.equal(signal.aborted, true);
	finish();
	await pending;
	assert.equal(h.statuses.get("usage-model-health"), undefined);
});

test("concurrent model selections coalesce in-flight fetch without duplicate HTTP requests", async (t) => {
	const h = harness(t);
	let finish!: (d: { windows: Record<string, number> }) => void;
	h.fetch.mock.mockImplementation(async () => new Promise<{ windows: Record<string, number> }>((resolve) => { finish = resolve; }));

	await h.event("session_start");
	assert.equal(h.fetch.mock.callCount(), 1);

	// Rapid model selections while request is in flight
	await h.event("model_select");
	await h.event("model_select");
	assert.equal(h.fetch.mock.callCount(), 1);

	finish({ windows: { "5h": 25 } });
	await flush();
	assert.match(h.statuses.get("openai-codex")!, /25%/);
});
