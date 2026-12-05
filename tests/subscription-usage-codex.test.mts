import assert from "node:assert/strict";
import test from "node:test";
import {
	codexCfg,
	codexWindowKey,
	parseCodexUsage,
	type CodexUsageResponse,
	type UsageData,
} from "../extensions/subscription-usage.ts";
import { mockTheme } from './helpers/subscription-usage.ts';

test("codexWindowKey classifies window durations", () => {
	assert.equal(codexWindowKey({ limit_window_seconds: 18_000 }), "5h");
	assert.equal(codexWindowKey({ limit_window_seconds: 86_400 }), "daily");
	assert.equal(codexWindowKey({ limit_window_seconds: 604_800 }), "weekly");
	assert.equal(codexWindowKey({ limit_window_seconds: 2_592_000 }), "monthly");
	assert.equal(codexWindowKey({ limit_window_seconds: 7_200 }), "2h");
	assert.equal(codexWindowKey({}, "fallback-key"), "fallback-key");
	assert.equal(
		codexWindowKey({ limit_window_seconds: 0 }, "fallback-key"),
		"fallback-key",
	);
});

test("parseCodexUsage parses dual-window response (5h + weekly)", () => {
	const response: CodexUsageResponse = {
		plan_type: "plus",
		rate_limit: {
			allowed: true,
			limit_reached: false,
			primary_window: {
				used_percent: 1,
				limit_window_seconds: 18000,
				reset_after_seconds: 17569,
				reset_at: 1787727518,
			},
			secondary_window: {
				used_percent: 45,
				limit_window_seconds: 604800,
				reset_after_seconds: 604369,
				reset_at: 1788314318,
			},
		},
	};

	const parsed = parseCodexUsage(response);
	assert.equal(parsed.plan, "plus");
	assert.deepEqual(parsed.windows, {
		"5h": 1,
		weekly: 45,
	});
	assert.deepEqual(parsed.resets, {
		"5h": 1787727518000,
		weekly: 1788314318000,
	});
});

test("parseCodexUsage handles single weekly window response", () => {
	const response: CodexUsageResponse = {
		plan_type: "team",
		rate_limit: {
			primary_window: {
				used_percent: 25,
				limit_window_seconds: 604800,
				reset_at: 1788314318,
			},
		},
	};

	const parsed = parseCodexUsage(response);
	assert.equal(parsed.plan, "team");
	assert.deepEqual(parsed.windows, {
		weekly: 25,
	});
	assert.deepEqual(parsed.resets, {
		weekly: 1788314318000,
	});
});

test("parseCodexUsage handles windows missing limit_window_seconds", () => {
	const response: CodexUsageResponse = {
		plan_type: "pro",
		rate_limit: {
			primary_window: {
				used_percent: 10,
				reset_at: 1000,
			},
			secondary_window: {
				used_percent: 60,
				reset_at: 5000,
			},
		},
	};

	const parsed = parseCodexUsage(response);
	assert.equal(parsed.plan, "pro");
	assert.deepEqual(parsed.windows, {
		"5h": 10,
		weekly: 60,
	});
});

test("parseCodexUsage parses rate_limit_reset_credits", () => {
	const response: CodexUsageResponse = {
		plan_type: "plus",
		rate_limit: {
			primary_window: {
				used_percent: 6,
				limit_window_seconds: 18000,
				reset_at: 1788991060,
			},
		},
		rate_limit_reset_credits: {
			available_count: 3,
			applicable_available_count: 0,
		},
	};
	const parsed = parseCodexUsage(response);
	assert.equal(parsed.resetsLeft, 3);
});

test("parseCodexUsage throws on empty response", () => {
	assert.throws(() => parseCodexUsage({}), /no usage data/);
});

test("codexCfg.render renders windows without a provider prefix", () => {
	const data: UsageData = {
		plan: "plus",
		windows: {
			"5h": 5,
			weekly: 50,
		},
		resets: {
			"5h": 1_000_000 + 4 * 3600_000,
			weekly: 1_000_000 + 3 * 86400_000,
		},
	};

	// Bars (default): `5h: <bar> · W: <bar>` (resets long past → ~<1m)
	const rendered = codexCfg.render(data, mockTheme);
	assert.match(rendered, /^5h:\s+░░░░░░\s+5% ~<1m · W: ███░░░\s+50% ~<1m$/);
	assert.doesNotMatch(rendered, /Codex|plus/i);

	// Percent style: bare colorized percentages with countdowns.
	assert.equal(
		codexCfg.render(data, mockTheme, undefined, "percent"),
		"5h 5% ~<1m · W 50% ~<1m",
	);
});

test("codexCfg.render handles weekly-only window", () => {
	const data: UsageData = {
		plan: "team",
		windows: {
			weekly: 75,
		},
		resets: {
			weekly: 1_000_000 + 2 * 86400_000,
		},
	};

	const rendered = codexCfg.render(data, mockTheme);
	assert.match(rendered, /^W: █████░\s+75%/);
	assert.doesNotMatch(rendered, /5h:/);
});

test("codexCfg.render displays banked resets when available", () => {
	const data: UsageData = {
		plan: "plus",
		windows: { "5h": 6, weekly: 16 },
		resetsLeft: 3,
	};
	const renderedBars = codexCfg.render(data, mockTheme);
	assert.match(renderedBars, /· 3 resets left$/);

	const renderedPercent = codexCfg.render(data, mockTheme, undefined, "percent");
	assert.match(renderedPercent, /· 3 resets left$/);

	const singleReset: UsageData = {
		plan: "plus",
		windows: { "5h": 6 },
		resetsLeft: 1,
	};
	assert.match(codexCfg.render(singleReset, mockTheme), /· 1 reset left$/);

	const zeroResets: UsageData = {
		plan: "plus",
		windows: { "5h": 6 },
		resetsLeft: 0,
	};
	assert.doesNotMatch(codexCfg.render(zeroResets, mockTheme), /reset/);
});
