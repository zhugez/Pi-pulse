import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createUsageCache } from "../extensions/subscription-usage/cache.ts";

const usage = { windows: { weekly: 7 } };

if (process.env.USAGE_CACHE_VICTIM) {
	const cache = createUsageCache(process.env.USAGE_CACHE_VICTIM);
	process.send?.("ready");
	for (;;) await cache.write("victim", usage);
}

// Every agent that added a lock in the instruction ablation retried for less time than the lock took to go stale,
// so the first write after a crash was dropped.
test("a session killed during a write does not make the next write fail", async (t) => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pi-pulse-crash-"));
	t.after(() => fs.rm(directory, { recursive: true, force: true }));
	const cachePath = path.join(directory, "usage.json");
	for (let round = 0; round < 4; round++) {
		const child = fork(fileURLToPath(import.meta.url), { env: { ...process.env, USAGE_CACHE_VICTIM: cachePath }, stdio: "ignore" });
		await once(child, "message");
		await sleep(40 + round * 17);
		child.kill("SIGKILL");
		await once(child, "exit");
	}
	await createUsageCache(cachePath).write("survivor", usage);
	assert.deepEqual((await createUsageCache(cachePath).read()).survivor?.data, usage);
});
