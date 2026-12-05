import assert from "node:assert/strict";
import test from "node:test";
import {
	resolveRefreshTargets,
	formatRefreshNotice,
	usageProviderCfgs,
} from "../extensions/subscription-usage.ts";

test("resolveRefreshTargets defaults to active and requires explicit all", () => {
	const all = usageProviderCfgs.map((c) => c.id);
	assert.deepEqual(resolveRefreshTargets("", usageProviderCfgs, "openai-codex")?.map((c) => c.id), ["openai-codex"]);
	assert.equal(resolveRefreshTargets("", usageProviderCfgs, "unsupported"), undefined);
	assert.deepEqual(resolveRefreshTargets("  ALL  ", usageProviderCfgs)?.map((c) => c.id), all);
	assert.deepEqual(
		resolveRefreshTargets("active", usageProviderCfgs, "openai-codex")?.map((c) => c.id),
		["openai-codex"],
	);
	assert.deepEqual(
		resolveRefreshTargets("OpenCode-Go", usageProviderCfgs)?.map((c) => c.id),
		["opencode-go"],
	);
	// Unambiguous aliases resolve to exactly one provider.
	assert.deepEqual(resolveRefreshTargets("codex", usageProviderCfgs)?.map((c) => c.id), [
		"openai-codex",
	]);
	assert.deepEqual(resolveRefreshTargets("zen", usageProviderCfgs)?.map((c) => c.id), [
		"opencode-go",
	]);
  for (const alias of ['google', 'antigravity-pool']) {
    assert.deepEqual(
      resolveRefreshTargets(alias, usageProviderCfgs)?.map((c) => c.id),
      ['antigravity-pool'],
    );
  }
	assert.deepEqual(resolveRefreshTargets("claude", usageProviderCfgs)?.map((c) => c.id), [
		"claude-cli",
	]);
	assert.deepEqual(resolveRefreshTargets("claude-cli", usageProviderCfgs)?.map((c) => c.id), [
		"claude-cli",
	]);
});

test("resolveRefreshTargets returns undefined for unresolvable targets", () => {
  assert.equal(resolveRefreshTargets('antigravity', usageProviderCfgs), undefined);
	assert.equal(resolveRefreshTargets("bogus", usageProviderCfgs), undefined);
	assert.equal(resolveRefreshTargets("active", usageProviderCfgs), undefined);
	assert.equal(resolveRefreshTargets("active", usageProviderCfgs, "ollama"), undefined);
});

test("resolveRefreshTargets never yields duplicates", () => {
	const ids = resolveRefreshTargets("all", usageProviderCfgs)!.map((c) => c.id);
	assert.equal(new Set(ids).size, ids.length);
});

test("formatRefreshNotice summarises single and fan-out outcomes", () => {
	assert.equal(formatRefreshNotice([]), "No usage providers to refresh");
	assert.equal(
		formatRefreshNotice([{ id: "openai-codex", outcome: "fetched" }]),
		"Usage refreshed for openai-codex",
	);
	assert.equal(
		formatRefreshNotice([{ id: "deepseek", outcome: "cached" }]),
		"Usage refresh finished from cache for deepseek",
	);
	assert.match(
		formatRefreshNotice([{ id: "deepseek", outcome: "skipped" }]),
		/skipped for deepseek \(no credentials\)/,
	);
	assert.match(
		formatRefreshNotice([{ id: "deepseek", outcome: "failed" }]),
		/failed for deepseek/,
	);
	assert.equal(
		formatRefreshNotice([
			{ id: "a", outcome: "fetched" },
			{ id: "b", outcome: "fetched" },
		]),
		"Usage refreshed for all 2 providers (a, b)",
	);
	const mixed = formatRefreshNotice([
		{ id: "a", outcome: "fetched" },
		{ id: "b", outcome: "cached" },
		{ id: "c", outcome: "skipped" },
		{ id: "d", outcome: "failed" },
	]);
	assert.match(mixed, /Usage refreshed for a/);
	assert.match(mixed, /from cache: b/);
	assert.match(mixed, /no credentials: c/);
	assert.match(mixed, /failed: d/);
	assert.equal(
		formatRefreshNotice([
			{ id: "a", outcome: "cached" },
			{ id: "b", outcome: "skipped" },
		]),
		"No usage data refreshed · from cache: a · no credentials: b",
	);
});
