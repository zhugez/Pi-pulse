import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { modelRefs } from "../extensions/advisor/src/config/state.ts";
import { resetConfigCache } from "../extensions/advisor/src/config/storage.ts";
import { AdvisorSessionState } from "../extensions/advisor/src/session-state.ts";
import { runFallbackAdvisorAttempt } from "../extensions/advisor/src/tools/consultation/attempts.ts";
import { registerToolLifecycle } from "../extensions/advisor/src/tools/register-lifecycle.ts";

const HANDOVER = "Anthropic performed an unsupported mid-output model fallback";

function gate(t: test.TestContext, results: any[]) {
  const dir = mkdtempSync(join(tmpdir(), "advisor-gate-outage-"));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  writeFileSync(join(dir, "advisor.json"), JSON.stringify({ advisor: "synthetic/advisor", advisorAutoLoopGate: true, gateFailureMode: "block-session" }));
  resetConfigCache();
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    resetConfigCache();
    rmSync(dir, { recursive: true, force: true });
  });
  const handlers = new Map<string, any>();
  const session = new AdvisorSessionState();
  let calls = 0;
  registerToolLifecycle({
    pi: { on: (name: string, fn: any) => handlers.set(name, fn), getActiveTools: () => ["ask_advisor", "bash"], sendMessage() {}, appendEntry() {} },
    session,
    reservedCalls: new Set(),
    herdrActivity: { start: () => () => {} },
    herdrBlock: { clear() {}, set() {} },
    scoutStatus: { clear() {}, register() {}, release() {}, update() {} },
    runGate: async () => results[Math.min(calls++, results.length - 1)],
  } as any);
  const ctx = { cwd: dir, isProjectTrusted: () => false, hasUI: false, abort() {}, model: { provider: "synthetic", id: "executor" } };
  const call = (command: string) => handlers.get("tool_call")({ toolName: "bash", input: { command }, toolCallId: "t" }, ctx);
  const repeat = async () => {
    let result: any;
    for (let i = 0; i < 20 && calls === 0; i++) result = await call("same");
    return result;
  };
  return { call, repeat, session, calls: () => calls };
}

test("a gate without a verdict blocks only the repeated call and asks again on the next repeat", async (t) => {
  const h = gate(t, [
    { ok: false, category: "provider-error", message: HANDOVER },
    { ok: true, decision: "proceed", markdown: "Decision: proceed", model: "synthetic/advisor", thinkingText: "", trigger: "repeated-tool-call" },
  ]);
  const failed = await h.repeat();
  assert.equal(h.calls(), 1);
  assert.equal(failed.block, true);
  assert.match(failed.reason, /provider-error[^]*other tool calls still work/);
  assert.equal(h.session.blocked, false);
  assert.equal(await h.call("same"), undefined);
  assert.equal(h.calls(), 2);
  assert.equal(await h.call("other"), undefined);
});

test("a blocked verdict still blocks the session", async (t) => {
  const h = gate(t, [{ ok: true, decision: "blocked", markdown: "Decision: blocked", model: "synthetic/advisor", thinkingText: "", trigger: "repeated-tool-call" }]);
  assert.equal((await h.repeat()).block, true);
  assert.equal((await h.call("other")).block, true);
});

test("a reply handed to another model midway is asked again from that model", async () => {
  assert.equal(modelRefs.advisorFallbackModel, undefined);
  const asked: string[] = [];
  const models: any[] = [
    { provider: "anthropic", id: "primary", compat: { allowedFallbackModels: [{ provider: "anthropic", model: "second" }] } },
    { provider: "anthropic", id: "second" },
  ];
  const ctx: any = {
    model: { provider: "synthetic", id: "executor" },
    modelRegistry: {
      find: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
      streamSimple: (model: any) => {
        asked.push(model.id);
        return { async *[Symbol.asyncIterator]() {}, result: async () => ({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Decision: proceed" }] }) };
      },
    },
  };
  const prepared: any = { messages: [], systemPrompt: "", privacyKey: "", redacted: false };
  const run = (message: string) => runFallbackAdvisorAttempt({ ctx } as any, "anthropic/primary", new Error(message), prepared);
  assert.equal((await run(HANDOVER)).model, "anthropic/second");
  await assert.rejects(run("overloaded"), /^Error: overloaded$/);
  assert.deepEqual(asked, ["second"]);
  // The match depends on Pi's wording.
  assert.ok(readFileSync("node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js", "utf8").includes(HANDOVER));
});
