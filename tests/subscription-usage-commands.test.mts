import assert from "node:assert/strict";
import test from "node:test";
import {
	MissingCredentialError,
	usageProviderCfgs,
} from "../extensions/subscription-usage.ts";
import { flush, harness } from "./helpers/subscription-usage-harness.ts";

test("/usage shows all providers", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	assert.ok(h.commands.has("usage"));
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	h.fetch.mock.mockImplementation(async () => ({
		windows: { "5h": 12, weekly: 34 },
		resets: { "5h": Date.now() + 3600_000, weekly: Date.now() + 86400_000 },
		plan: "plus",
	}));
	await h.commands.get("usage")!.handler("", h.ctx);
	await flush();
	const last = notices.at(-1)!;
	assert.match(last, /Subscription usage — openai-codex/);
	assert.match(last, /• 5h\s+12%/);
	assert.match(last, /• weekly\s+34%/);
	// Default view covers every provider; unconfigured ones report no data.
	assert.match(last, /opencode-go/);
	assert.match(last, /antigravity/);
});

test("/usage works while hidden without fetching", async (t) => {
	const h = harness(t, "off");
	await h.event("session_start");
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("", h.ctx);
	await flush();
	assert.equal(h.fetch.mock.callCount(), 0);
	assert.match(notices.at(-1)!, /opencode-go/);
	assert.match(notices.at(-1)!, /Usage hidden/);
});

test("/usage toggle cycles footer style", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("toggle", h.ctx);
	await flush();
	assert.match(notices.at(-1)!, /Subscription usage style: percent/);
	await h.commands.get("usage")!.handler("toggle bars", h.ctx);
	await flush();
	assert.match(notices.at(-1)!, /Subscription usage style: bars/);
});

test("/usage refresh all force-fetches every provider explicitly", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	assert.equal(h.fetch.mock.callCount(), 1);
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("refresh all", h.ctx);
	await flush();
	// Session start fetched the active provider only; explicit all fans out.
	assert.equal(h.fetch.mock.callCount(), 2);
	for (const [id, mocked] of Object.entries(h.providerFetches)) {
		if (id === "openai-codex") continue;
		assert.equal(mocked.mock.callCount(), 1, id);
	}
	assert.match(notices.at(-1)!, new RegExp(`Usage refreshed for all ${usageProviderCfgs.length} providers`));
});

test("/usage refresh <provider> refreshes only that provider", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("refresh deepseek", h.ctx);
	await flush();
	assert.equal(h.providerFetches.deepseek.mock.callCount(), 1);
	assert.equal(h.providerFetches["opencode-go"].mock.callCount(), 0);
	assert.equal(h.fetch.mock.callCount(), 1); // session start only
	assert.equal(notices.at(-1), "Usage refreshed for deepseek");
});

test("/usage refresh active and provider aliases target one provider", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("refresh active", h.ctx);
	await flush();
	assert.equal(notices.at(-1), "Usage refreshed for openai-codex");
	// `codex` is an unambiguous alias for the openai-codex provider.
	await h.commands.get("usage")!.handler("refresh codex", h.ctx);
	await flush();
	assert.equal(notices.at(-1), "Usage refreshed for openai-codex");
	assert.equal(h.providerFetches.deepseek.mock.callCount(), 0);
	assert.equal(h.providerFetches["opencode-go"].mock.callCount(), 0);
});

test("/usage refresh with an unknown target warns without any request", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	const notices: { msg: string; level?: string }[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string, level?: string) => void }).notify = (msg, level) =>
		notices.push({ msg, level });
	const before = [h.fetch.mock.callCount(), h.providerFetches.deepseek.mock.callCount()];
	await h.commands.get("usage")!.handler("refresh bogus", h.ctx);
	await flush();
	assert.equal(notices.at(-1)!.level, "warning");
	assert.match(notices.at(-1)!.msg, /Unknown usage provider/);
	assert.deepEqual([h.fetch.mock.callCount(), h.providerFetches.deepseek.mock.callCount()], before);
});

test("fan-out refresh writes a footer status for the active provider only", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	await h.commands.get("usage")!.handler("refresh all", h.ctx);
	await flush();
	// Providers we are not using must not leak status widgets into the footer.
	for (const cfg of usageProviderCfgs) {
		if (cfg.id === "openai-codex") continue;
		assert.equal(h.statuses.get(cfg.id), undefined, cfg.id);
	}
	assert.match(h.statuses.get("openai-codex")!, /12%/);
});

test("a provider without credentials is reported as skipped, not failed", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	h.providerFetches.deepseek.mock.mockImplementation(async () => {
		throw new MissingCredentialError("no API key (DEEPSEEK_API_KEY or auth.json)");
	});
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("refresh all", h.ctx);
	await flush();
	assert.match(notices.at(-1)!, /no credentials: deepseek/);
	assert.doesNotMatch(notices.at(-1)!, /failed:/);
});

test("a provider whose fetch rejects is reported as failed", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	h.providerFetches.deepseek.mock.mockImplementation(async () => {
		throw new Error("HTTP 503");
	});
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("refresh all", h.ctx);
	await flush();
	assert.match(notices.at(-1)!, /failed: deepseek/);
});

test("/usage help and unknown subcommands notify", async (t) => {
	const h = harness(t);
	await h.event("session_start");
	const notices: string[] = [];
	(h.ctx.ui as unknown as { notify: (msg: string) => void }).notify = (msg: string) => notices.push(msg);
	await h.commands.get("usage")!.handler("help", h.ctx);
	await h.commands.get("usage")!.handler("bogus", h.ctx);
	await flush();
	assert.match(notices[0], /\/usage toggle/);
	assert.match(notices[1], /Unknown subcommand/);
});
