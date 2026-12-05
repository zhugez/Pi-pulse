import assert from "node:assert/strict";
import test from "node:test";
import {
	bar,
	cap,
	detailBar,
	fetchAgeLabel,
	normalizeUsageData,
	normalizePrefs,
	normalizeUsageMode,
	normalizeUsageStyle,
	earliestReset,
	resetLabel,
	windowSegment,
	type UsageData,
} from "../extensions/subscription-usage.ts";
import { mockTheme } from './helpers/subscription-usage.ts';

test("cap capitalizes strings", () => {
	assert.equal(cap("plus"), "Plus");
	assert.equal(cap("pro"), "Pro");
	assert.equal(cap("team"), "Team");
	assert.equal(cap(""), "");
});

test("usage payload normalization clamps percentages and drops malformed data", () => {
	assert.deepEqual(
		normalizeUsageData({
			windows: { high: 150, low: -10, okay: 42.5, invalid: Number.NaN },
			plan: "  plus  ",
			resets: { okay: 1_000, invalid: Number.NaN },
		}),
		{
			windows: { high: 100, low: 0, okay: 42.5 },
			plan: "plus",
			resets: { okay: 1_000 },
		},
	);
	assert.deepEqual(
		normalizeUsageData({
			windows: { okay: 10 },
			resetsLeft: 3,
		}),
		{
			windows: { okay: 10 },
			resetsLeft: 3,
		},
	);
	assert.deepEqual(
		normalizeUsageData({
			windows: { okay: 10 },
			resetsLeft: -1,
		}),
		{
			windows: { okay: 10 },
		},
	);
	assert.equal(
		normalizeUsageData({ windows: { invalid: Number.NaN } }),
		undefined,
	);
	assert.equal(normalizeUsageData([]), undefined);
});

test("resetLabel formats countdowns correctly", () => {
	const now = 1_000_000;
	assert.equal(resetLabel(now + 30_000, now), "~<1m");
	assert.equal(resetLabel(now + 60_000, now), "~<1m");
	assert.equal(resetLabel(now + 5 * 60_000, now), "~5m");
	assert.equal(resetLabel(now + 4 * 3600_000, now), "~4h");
	assert.equal(resetLabel(now + 3 * 86400_000, now), "~3d");
	assert.equal(resetLabel(now + 14 * 86400_000, now), "~14d");
	assert.equal(resetLabel(now + 35 * 86400_000, now), "~5w");
	assert.equal(resetLabel(Number.NaN, now), "~?");
});

test("windowSegment renders bars and percent styles", () => {
	const resets = { k: 1_000_000 + 120_000 };
	const now = 1_000_000;
	assert.match(
		windowSegment(50, resets, "k", mockTheme, "bars", now),
		/███░░░\s+50% ~2m/,
	);
	assert.equal(
		windowSegment(50, resets, "k", mockTheme, "percent", now),
		"50% ~2m",
	);
});

test("normalizeUsageStyle/Mode/Prefs validate input", () => {
	assert.equal(normalizeUsageStyle("bars"), "bars");
	assert.equal(normalizeUsageStyle("percent"), "percent");
	assert.equal(normalizeUsageStyle("fancy"), undefined);
	assert.equal(normalizeUsageStyle(undefined), undefined);

	assert.equal(normalizeUsageMode("bars"), "bars");
	assert.equal(normalizeUsageMode("percent"), "percent");
	assert.equal(normalizeUsageMode("off"), "off");
	assert.equal(normalizeUsageMode("nope"), undefined);

	assert.deepEqual(normalizePrefs({ mode: "percent" }), { mode: "percent" });
	assert.deepEqual(normalizePrefs({ mode: "off" }), { mode: "off" });
	// Legacy pre-toggle pref files carried a bare { style } field.
	assert.deepEqual(normalizePrefs({ style: "percent" }), { mode: "percent" });
	assert.deepEqual(normalizePrefs(undefined), { mode: "bars" });
	assert.deepEqual(normalizePrefs("junk"), { mode: "bars" });
	assert.deepEqual(normalizePrefs({ mode: "nope", style: 42 }), {
		mode: "bars",
	});
});

test("earliestReset selects the minimum reset timestamp across windows", () => {
	const data: UsageData = {
		windows: { "5h": 10, weekly: 20 },
		resets: {
			"5h": 1_700_000_000,
			weekly: 1_800_000_000,
		},
	};

	assert.equal(earliestReset(data), 1_700_000_000);
});

test("bar renders proper cell count and color bands", () => {
	assert.equal(bar(0, undefined, "key", mockTheme), "░░░░░░  0%");
	assert.equal(bar(50, undefined, "key", mockTheme), "███░░░  50%");
	assert.equal(bar(100, undefined, "key", mockTheme), "██████  100%");
	assert.equal(bar(150, undefined, "key", mockTheme), "██████  100%");
	assert.equal(bar(-10, undefined, "key", mockTheme), "░░░░░░  0%");
	assert.equal(bar(Number.NaN, undefined, "key", mockTheme), "░░░░░░  0%");
});

test("detailBar renders theme-free cells and clamps", () => {
	assert.equal(detailBar(0), "░░░░░░");
	assert.equal(detailBar(50), "███░░░");
	assert.equal(detailBar(100), "██████");
	assert.equal(detailBar(150), "██████");
	assert.equal(detailBar(-10), "░░░░░░");
	assert.equal(detailBar(Number.NaN), "░░░░░░");
});

test("fetchAgeLabel formats cache freshness", () => {
	const now = 1_000_000;
	assert.equal(fetchAgeLabel(now - 30_000, now), "just now");
	assert.equal(fetchAgeLabel(now - 5 * 60_000, now), "5m ago");
	assert.equal(fetchAgeLabel(now - 3 * 3600_000, now), "3h ago");
	assert.equal(fetchAgeLabel(now - 3 * 86400_000, now), "3d ago");
	assert.equal(fetchAgeLabel(Number.NaN, now), "unknown age");
});

test("earliestReset falls back to standard interval if expired reset was already fetched", () => {
	const now = 1_000_000;
	const data: UsageData = {
		windows: { "5h": 20 },
		resets: { "5h": now - 10_000 },
	};
	const earliest = earliestReset(data, "gpt-5", "openai-codex", now);
	assert.equal(earliest, now - 10_000);
});
