import assert from "node:assert/strict";
import test from "node:test";
import {
	formatUsageDetails,
} from "../extensions/subscription-usage.ts";

test("formatUsageDetails lists every window with resets, plan, and freshness", () => {
	const now = Date.parse("2026-09-06T12:00:00Z");
	const text = formatUsageDetails(
		{
			windows: { weekly: 51, "5h": 12.5 },
			resets: { "5h": now + 4 * 3600_000, weekly: now + 3 * 86400_000 },
			plan: "plus",
		},
		"openai-codex",
		{ modelId: "gpt-5", fetchedAt: now - 5 * 60_000, now },
	);
	const lines = text.split("\n");
	assert.equal(lines[0], "Subscription usage — openai-codex (plus) • gpt-5");
	// Preferred order: 5h before weekly regardless of input order.
	assert.match(lines[1], /• 5h\s+12\.5% .* resets ~4h \(23:00 GMT\+7\)/);
	assert.match(lines[2], /• weekly\s+51% .* resets ~3d \(09-09 19:00 GMT\+7\)/);
	assert.equal(lines[3], "Updated 5m ago");
});

test("formatUsageDetails renders multi-account pooled breakdown", () => {
	const now = Date.parse("2026-09-06T12:00:00Z");
	const text = formatUsageDetails(
		{
			windows: { "3p-5h": 0, "3p-weekly": 100 },
			plan: "Pro",
			accounts: [
				{
					id: "tester@gmail.com",
					active: true,
					plan: "Pro",
					windows: { "3p-5h": 0, "3p-weekly": 100 },
					resets: { "3p-5h": now + 5 * 3600_000 },
				},
				{
					id: "other@gmail.com",
					active: false,
					cooldown: true,
					plan: "Pro",
					windows: { "3p-5h": 100, "3p-weekly": 50 },
					resets: { "3p-5h": now + 2 * 3600_000 },
				},
			],
		},
		"antigravity",
		{ modelId: "gemini-3.8-flash", fetchedAt: now - 60_000, now },
	);
	assert.match(text, /Subscription usage — antigravity \(2 accounts pooled\) • gemini-3\.8-flash/);
	assert.match(text, /● tester@gmail\.com \[active • Pro\]/);
	assert.match(text, /• 3p-5h\s+0% ░░░░░░/);
	assert.match(text, /⏳ other@gmail\.com \[cooldown • Pro\]/);
	assert.match(text, /• 3p-5h\s+100% ██████/);
	assert.match(text, /Updated 1m ago/);
});

test("formatUsageDetails handles missing resets and empty data", () => {
	const text = formatUsageDetails({ windows: { rolling: 2 } }, "opencode-go", {});
	assert.match(text, /Subscription usage — opencode-go/);
	assert.match(text, /• rolling\s+2% ░░░░░░/);
	assert.equal(formatUsageDetails({ windows: {} }, "openai-codex"), "openai-codex: no usage data");
});

test("formatUsageDetails lists resets left when present", () => {
	const text = formatUsageDetails(
		{
			windows: { "5h": 6, weekly: 16 },
			resetsLeft: 3,
		},
		"openai-codex",
	);
	assert.match(text, /• resets:\s+3 left/);

	const textZero = formatUsageDetails(
		{
			windows: { "5h": 6 },
			resetsLeft: 0,
		},
		"openai-codex",
	);
	assert.match(textZero, /• resets:\s+0 left/);
});
