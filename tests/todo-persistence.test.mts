import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const { createJiti } = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"))("jiti");
const jiti = createJiti(import.meta.url);
const { registerTodoTool } = await jiti.import(new URL("../extensions/todo/todo.js", import.meta.url).href) as typeof import("../extensions/todo/todo.ts");
const { replayFromBranch } = await jiti.import(new URL("../extensions/todo/state/replay.js", import.meta.url).href) as typeof import("../extensions/todo/state/replay.ts");
const { evictSession, getState } = await jiti.import(new URL("../extensions/todo/state/store.js", import.meta.url).href) as typeof import("../extensions/todo/state/store.ts");

function fixture(t: test.TestContext, id: string) {
  const entries: unknown[] = [];
  let fail = false;
  let tool: any;
  registerTodoTool({ registerTool: (def: any) => { tool = def; }, appendEntry: (customType: string, data: unknown) => { if (fail) throw new Error("synthetic persistence failure"); entries.push({ type: "custom", customType, data }); } } as any);
  t.after(() => evictSession(id));
  const ctx = { sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  return { ctx, entries, call: (params: unknown) => tool.execute("synthetic", params, undefined, undefined, ctx), fail: (value: boolean) => { fail = value; } };
}

test("todo nested calls persist replay state and stay isolated from sibling sessions", async t => {
  const a = fixture(t, "synthetic-a"), b = fixture(t, "synthetic-b");
  await a.call({ action: "create", tasks: [{ subject: "First" }, { subject: "Second" }] });
  await b.call({ action: "create", subject: "Sibling" });
  assert.deepEqual(replayFromBranch(a.ctx), getState("synthetic-a"));
  assert.equal(getState("synthetic-b").tasks[0]?.subject, "Sibling");
  const count = a.entries.length;
  await a.call({ action: "list" });
  assert.equal(a.entries.length, count, "reads do not persist snapshots");
  a.entries.push({ type: "message", message: { role: "toolResult", toolName: "todo", details: { tasks: [], nextId: 99 } } });
  a.entries.push({ type: "custom", customType: "rpiv-todo-state", data: { tasks: ["corrupt synthetic task"], nextId: 100 } });
  assert.deepEqual(replayFromBranch(a.ctx), getState("synthetic-a"), "valid native snapshot wins over stale result and corrupt snapshot");
});

test("todo failed persistence never publishes an unrecorded mutation or consumes an ID", async t => {
  const h = fixture(t, "synthetic-failure");
  for (const params of [{ action: "create", subject: "Retry once" }, { action: "update", id: 1, status: "in_progress" }, { action: "clear" }]) {
    const before = structuredClone(getState("synthetic-failure"));
    h.fail(true);
    await assert.rejects(h.call(params), /synthetic persistence failure/);
    assert.deepEqual(getState("synthetic-failure"), before);
    h.fail(false);
    await h.call(params);
    if (params.action === "create") assert.equal(getState("synthetic-failure").tasks[0]?.id, before.nextId);
    assert.deepEqual(replayFromBranch(h.ctx), getState("synthetic-failure"));
  }
});

test("todo independent batch creation preserves the sequential result with fewer calls", async t => {
  for (const count of [1, 3, 10, 20]) {
    const sequential = fixture(t, `synthetic-sequential-${count}`);
    const batch = fixture(t, `synthetic-batch-${count}`);
    const tasks = Array.from({ length: count }, (_, i) => ({ subject: `Synthetic task ${i + 1}` }));
    for (const task of tasks) await sequential.call({ action: "create", ...task });
    await batch.call({ action: "create", tasks });
    assert.deepEqual(replayFromBranch(batch.ctx), replayFromBranch(sequential.ctx));
    assert.equal(sequential.entries.length, count);
    assert.equal(batch.entries.length, 1);
    t.diagnostic(JSON.stringify({ scenario: "independent-todo-creation", tasks: count, sequentialCalls: count, batchCalls: 1, sequentialSnapshots: sequential.entries.length, batchSnapshots: batch.entries.length }));
  }
});
