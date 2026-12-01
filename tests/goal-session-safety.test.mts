import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { GoalAuditMessages, filterGoalSessionContext, isDelegatedGoalSession } from "../extensions/goal/goal-session-safety.ts";

test("goal context removes display audits without breaking tool pairs or inheriting child goal ownership", () => {
  const call = { role: "assistant", content: [{ type: "toolCall", id: "call" }] };
  const result = { role: "toolResult", toolCallId: "call" };
  const goal = { role: "custom", customType: "pi-goal-event", details: { goalId: "synthetic" } };
  const messages = [call, { role: "custom", customType: "pi-goal-audit-event" }, result, goal];
  assert.deepEqual(filterGoalSessionContext(messages), [call, result, goal]);
  assert.deepEqual(filterGoalSessionContext(messages, true), [call, result]);
  assert.equal(filterGoalSessionContext([call, result]), null);
  assert.equal(isDelegatedGoalSession({ PI_SUBAGENT_CHILD: "1" }), true);
  assert.equal(isDelegatedGoalSession({ PI_SUBAGENT_DEPTH: "2" }), true);
  assert.equal(isDelegatedGoalSession({ PI_SUBAGENT_DEPTH: "0" }), false);
});

test("goal audit output waits for idle and stale callbacks preserve replacement-session output", () => {
  const queue = new GoalAuditMessages();
  let idle = false;
  const ctx = { sessionManager: { getSessionId: () => "replacement" }, isIdle: () => idle } as unknown as ExtensionContext;
  const stale = { sessionManager: { getSessionId: () => "old" }, isIdle: () => { throw new Error("This extension ctx is stale after session replacement or reload."); } } as unknown as ExtensionContext;
  const sent: unknown[] = [];
  const pi = { sendMessage: (message: unknown, options: unknown) => sent.push({ message, options }) } as unknown as ExtensionAPI;
  const message = { customType: "pi-goal-audit-event", content: "synthetic", display: true };
  queue.enqueue(ctx, message);
  assert.equal(queue.flush(stale, pi), false);
  assert.equal(queue.flush(ctx, pi), true);
  assert.equal(sent.length, 0);
  idle = true;
  assert.equal(queue.flush(ctx, pi), true);
  assert.deepEqual(sent, [{ message, options: { triggerTurn: false } }]);
  queue.flush(ctx, pi);
  assert.equal(sent.length, 1);
});
