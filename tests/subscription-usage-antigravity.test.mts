import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { antigravityCfg, MissingCredentialError } from "../extensions/subscription-usage.ts";
import { parseAgyUsage } from "../extensions/subscription-usage/antigravity-usage.ts";

test("agy usage rows become used-percent windows per pool", () => {
	const reset = "2099-01-03T07:43:13Z";
	assert.deepEqual(
		parseAgyUsage(
			[
				"Fetching usage...",
				`Gemini Models\tWeekly Limit Remaining\t22%\t${reset}`,
				"Gemini Models\tFive Hour Limit Remaining\t50%\t",
				"Claude and GPT models\tWeekly Limit Remaining\t100%\t",
				"Gemini Models\tWeekly Limit Remaining\tunknown\t",
			].join("\n"),
		),
		{ windows: { "gemini-weekly": 78, "gemini-5h": 50, "3p-weekly": 0 }, resets: { "gemini-weekly": Date.parse(reset) } },
	);
});

test("quota comes from the agy CLI, with redacted failures", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-pulse-agy-usage-"));
	const previous = process.env.ANTIGRAVITY_ACP_BIN;
	t.after(() => {
		if (previous === undefined) delete process.env.ANTIGRAVITY_ACP_BIN;
		else process.env.ANTIGRAVITY_ACP_BIN = previous;
		rmSync(dir, { recursive: true, force: true });
	});
	const agy = join(dir, "agy");
	const fake = (script: string) => writeFileSync(agy, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	process.env.ANTIGRAVITY_ACP_BIN = agy;

	await assert.rejects(antigravityCfg.fetchUsage(), MissingCredentialError);
	fake("printf 'Gemini Models\\tWeekly Limit Remaining\\t40%%\\t\\n'");
	assert.deepEqual((await antigravityCfg.fetchUsage()).windows, { "gemini-weekly": 60 });
	fake("echo 'login failed for ya29.private-token-value' >&2; exit 1");
	await assert.rejects(antigravityCfg.fetchUsage(), (error: Error) => {
		assert.match(error.message, /login failed/);
		assert.doesNotMatch(error.message, /private-token/);
		return true;
	});
	fake("echo 'Not signed in'");
	await assert.rejects(antigravityCfg.fetchUsage(), /agy login/);
});
