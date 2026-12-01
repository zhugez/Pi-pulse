import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerToolLifecycle } from "../extensions/advisor/src/tools/register-lifecycle.ts";
import { AdvisorSessionState } from "../extensions/advisor/src/session-state.ts";
import { resetConfigCache } from "../extensions/advisor/src/config/storage.ts";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import { GoalRuntime } from "../extensions/goal/goal-runtime.ts";
import { registerGoalEvents } from "../extensions/goal/goal-events.ts";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "audit-advisor-lifecycle-"));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = prior; resetConfigCache(); rmSync(dir, { recursive: true, force: true }); });
  resetConfigCache();
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  const notices: string[] = [];
  const reservedCalls = new Set<string>();
  const session = new AdvisorSessionState();
  registerToolLifecycle({ pi: { on: (name: string, fn: any) => handlers.set(name, fn), getActiveTools: () => ["ask_advisor", "todo"] }, session, reservedCalls, herdrActivity: {}, herdrBlock: { clear: () => {} }, scoutStatus: { clear: () => {} }, runGate: async () => { throw new Error("unexpected network gate"); } } as any);
  const ctx = { cwd: dir, isProjectTrusted: () => false, hasUI: true, model: { provider: "synthetic", id: "executor" }, ui: { notify: (text: string) => notices.push(text), setStatus: () => {} } };
  return { dir, ctx, notices, session, reservedCalls, handlers, fire: (name: string, event: any = {}) => handlers.get(name)!(event, ctx) };
}

test("advisor lifecycle isolates invalid configuration and recovers prompt policy after repair", t => {
  const h = fixture(t);
  writeFileSync(join(h.dir, "advisor.json"), "{invalid synthetic JSON");
  const event = () => ({ systemPromptOptions: { sections: { advisor_invocation_settings: "stale" } } });
  const first = event();
  assert.doesNotThrow(() => h.fire("before_agent_start", first));
  assert.equal(first.systemPromptOptions.sections.advisor_invocation_settings, undefined);
  assert.equal(h.fire("tool_call", { toolName: "todo", input: { action: "list" }, toolCallId: "synthetic" }), undefined);
  h.fire("before_agent_start", event());
  assert.equal(h.notices.length, 1, "one notification per configuration outage");
  writeFileSync(join(h.dir, "advisor.json"), "{}");
  const repaired = event();
  assert.ok(h.fire("before_agent_start", repaired)?.message);
  assert.match(repaired.systemPromptOptions.sections.advisor_invocation_settings, /Advisor invocation settings/);
  writeFileSync(join(h.dir, "advisor.json"), "{invalid synthetic JSON");
  h.fire("before_agent_start", event());
  assert.equal(h.notices.length, 2, "a new outage after repair is reported");
});

test("advisor lifecycle preserves an explicit session block and clears reservations at settlement", t => {
  const h = fixture(t);
  writeFileSync(join(h.dir, "advisor.json"), "{invalid synthetic JSON");
  h.session.block("synthetic denial");
  assert.deepEqual(h.fire("tool_call", { toolName: "todo" }), { block: true, reason: "synthetic denial" });
  h.reservedCalls.add("blocked-before-execute");
  h.fire("agent_settled");
  assert.equal(h.reservedCalls.size, 0);
  h.reservedCalls.add("stale-session-reservation");
  h.fire("session_start");
  assert.equal(h.reservedCalls.size, 0);
  assert.equal(h.session.blocked, false);
  h.fire("session_shutdown");
});

test("goal and Advisor guards compose before todo execution in the SDK dispatcher", async t => {
  const h = fixture(t);
  const runtime = new GoalRuntime({ getGoal: () => null, isActionable: () => false, sendFollowUp: () => { throw new Error("unexpected continuation"); } });
  const handlers = new Map<string, any[]>();
  registerGoalEvents({
    pi: { on: (name: string, fn: any) => { const list = handlers.get(name) ?? []; list.push(fn); handlers.set(name, list); } },
    scheduler: { isDenied: () => false, recordWork: () => {} },
    currentTurnStoppedGoalId: () => runtime.currentTurnStoppedGoalId(), runtime,
    isActionableContinuationGoal: () => false,
    isStaleCheckpointBlockedToolCall: (name: string) => runtime.isStaleCheckpointBlocked(name),
  } as any);
  const advisor = new Map([...h.handlers].map(([name, fn]) => [name, [fn]]));
  const runner = new ExtensionRunner([{ path: "goal", handlers }, { path: "advisor", handlers: advisor }] as any, {} as any, h.dir, {} as any, {} as any);
  runner.createContext = () => h.ctx as any;
  const event = (toolName: string) => ({ type: "tool_call" as const, toolName, toolCallId: "synthetic", input: { action: "list" } });
  runtime.markTurnStopped("synthetic-goal");
  const stopped = await runner.emitToolCall(event("todo"));
  assert.equal(stopped?.block, true);
  assert.match(stopped!.reason!, /already stopped/);
  assert.equal(await runner.emitToolCall(event("get_goal")), undefined);
  runtime.advanceTurn();
  h.session.block("synthetic Advisor denial");
  assert.match((await runner.emitToolCall(event("todo")))!.reason!, /synthetic Advisor denial/);
  h.fire("session_start");
  assert.equal(await runner.emitToolCall(event("todo")), undefined);
  runtime.setCheckpoint("stale-goal");
  assert.match((await runner.emitToolCall(event("todo")))!.reason!, /no longer active/);
});
