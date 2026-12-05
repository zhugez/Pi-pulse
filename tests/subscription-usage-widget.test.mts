import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";
import { type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { flush, harness } from "./helpers/subscription-usage-harness.ts";

test("xingchi usage ribbon stays readable on resize, preserves stale warnings and follows theme changes", async (t) => {
 const h = harness(t);
 h.ctx.model = { provider: "xingchiapi", id: "test" } as typeof h.ctx.model;
 h.providerFetches.xingchiapi.mock.mockImplementation(async () => ({ windows: {}, balance: { currency: "USD", total: 882.28 }, plan: "xingchiapi · unrestricted · 801 requests today" }));
 const widgets = new Map<string, Component>();
 Object.assign(h.ctx.ui, { setWidget(key: string, factory: Parameters<ExtensionContext["ui"]["setWidget"]>[1]) {
  if (!factory) widgets.delete(key);
  else if (typeof factory === "function") widgets.set(key, factory({} as never, h.ctx.ui.theme));
 } });
 await h.event("session_start");
 const widget = widgets.get("subscription-usage:xingchiapi")!;
 assert.ok(widget);
 assert.equal(h.statuses.get("xingchiapi"), undefined);
 assert.deepEqual(widget.render(80), ["xingchi  $882.28 balance   801 req today   unrestricted"]);
 for (let width = 1; width <= 120; width++) {
  const lines = widget.render(width);
  assert.ok(lines.every((line) => visibleWidth(line) <= width), `overflow at ${width}`);
  const text = lines.map(stripVTControlCharacters).join("").replaceAll(" ", "");
  for (const value of ["xingchi", "$882.28", "balance", "801reqtoday", "unrestricted"]) assert.ok(text.includes(value), value);
  assert.doesNotMatch(text, /usage:|○/);
 }
 h.ctx.ui.theme.fg = (_color: string, text: string) => `\x1b[33m${text}\x1b[39m`;
 widget.invalidate();
 assert.ok(widget.render(80).join("").includes("\x1b[1m$882.28\x1b[22m"));
 h.providerFetches.xingchiapi.mock.mockImplementation(async () => { throw new Error("temporary outage"); });
 await h.commands.get("usage")!.handler("refresh", h.ctx);
 const stale = widgets.get("subscription-usage:xingchiapi")!;
 const warning = stripVTControlCharacters(stale.render(80).join(""));
 assert.match(warning, /\$882\.28.*801 req today.*⚠/);
 assert.doesNotMatch(warning, /usage:|○/);
 h.ctx.ui.theme.fg = (_color: string, text: string) => text;
 stale.invalidate();
 assert.ok(!stale.render(80).join("").includes("\x1b"));
});

test("xingchi usage fallback uses its own provider label without inventing missing usage", async (t) => {
 const h = harness(t);
 h.ctx.model = { provider: "xingchiapi", id: "test" } as typeof h.ctx.model;
 await h.event("session_start");
 assert.equal(h.statuses.get("xingchiapi"), "xingchi  $42.00 balance");
});

test("usage widget reflows on resize without losing quota or sharing the throughput line", async (t) => {
	const h = harness(t);
	let widget: Component | undefined;
	const currentWidget = (): Component | undefined => widget;
	h.ctx.ui.theme.fg = (_color: string, text: string) => `\x1b[33m${text}\x1b[0m`;
	Object.assign(h.ctx.ui, {
		setWidget(_key: string, factory: Parameters<ExtensionContext["ui"]["setWidget"]>[1], options: unknown) {
			assert.deepEqual(options, { placement: "belowEditor" });
			widget = typeof factory === "function"
				? factory({} as never, h.ctx.ui.theme) : undefined;
		},
	});
	h.fetch.mock.mockImplementation(async () => ({
		windows: { "Pool 5h used": 0, "Pool W used": 11, "Limit 5h used": 2, "Limit W used": 34 },
		resets: { "Limit 5h used": Date.now() + 4 * 3600_000 },
		plan: "codex-lb",
	}));
	await h.event("session_start");
	assert.ok(widget, "usage should use a width-aware widget, not a truncated footer status");
	assert.equal(h.statuses.get("openai-codex"), undefined);
	assert.match(stripVTControlCharacters(widget.render(200).join("\n")), /^○ 󰘨 usage: /);
	assert.match(widget.render(200).join("\n"), /░/);
	for (const width of [100, 80, 60, 40, 20, 10, 1]) {
		const lines = widget.render(width);
		assert.ok(lines.every((line) => visibleWidth(line) <= width), `overflow at ${width}`);
		if (width >= 20) {
			const text = lines.join(" ");
			for (const percent of ["0%", "11%", "2%", "34%"]) assert.ok(text.includes(percent), text);
			assert.match(text, /Pool/);
			assert.match(text, /Limit/);
			assert.match(text, /~4h/);
			assert.doesNotMatch(text, /░|█|\.\.\./);
		}
	}
	assert.match(widget.render(200).join("\n"), /░/, "bars return when widened");
	await h.commands.get("usage")!.handler("toggle off", h.ctx);
	assert.equal(widget, undefined);
	await h.commands.get("usage")!.handler("toggle bars", h.ctx);
	await flush();
	assert.ok(currentWidget());
	h.fetch.mock.mockImplementation(async () => { throw new Error("temporary outage"); });
	await h.commands.get("usage")!.handler("refresh", h.ctx);
	const restored = currentWidget();
	assert.ok(restored);
	assert.match(restored.render(60).join(" "), /⚠/);
	h.ctx.ui.theme.fg = (_color: string, text: string) => text;
	restored.invalidate();
	assert.doesNotMatch(restored.render(60).join(" "), /\x1b/, "theme is recomputed, not cached");
	h.ctx.model = { provider: "unconfigured", id: "other" } as typeof h.ctx.model;
	await h.event("model_select");
	assert.equal(widget, undefined);
	await h.event("session_shutdown");
	assert.equal(widget, undefined);
});
