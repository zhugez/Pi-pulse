import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoalScheduler } from "../extensions/goal/goal-scheduler.ts";
import { GoalService } from "../extensions/goal/goal-service.ts";
import { newGoalScheduler } from "../extensions/goal/goal-scheduler-state.ts";
import { writeActiveGoalFile, parseGoalFile, invalidateGoalPoolCache, readActiveGoalPool, readActiveGoalPoolAsync } from "../extensions/goal/storage/goal-files.ts";
import { invalidateGoalSettingsCache } from "../extensions/goal/goal-settings.ts";


function fixture(t: test.TestContext, settings: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "audit-goal-scheduler-"));
  const keys = [...Object.keys(process.env).filter(k => k.startsWith("PI_GOAL_")), "PI_CODING_AGENT_DIR"];
  const prior = new Map(keys.map(k => [k, process.env[k]]));
  for (const key of keys) delete process.env[key];
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  mkdirSync(join(dir, ".pi"));
  writeFileSync(join(dir, ".pi", "goal-settings.json"), JSON.stringify(settings));
  invalidateGoalSettingsCache();
  invalidateGoalPoolCache();
  const notices: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  let queued = 0, aborted = 0, held = false;
  const ctx: any = { cwd: dir, goalStorageRoot: join(dir, ".pi", "goals"), sessionManager: { getSessionId: () => "synthetic-session", getBranch: () => [] }, ui: { notify: (s: string) => notices.push(s) }, abort: () => aborted++ };
  const stamp = new Date().toISOString();
  const initial = writeActiveGoalFile(ctx, { id: "synthetic-goal", objective: "Synthetic scheduler audit", status: "active", autoContinue: true, sisyphus: false, usage: { tokensUsed: 0, activeSeconds: 0 }, createdAt: stamp, updatedAt: stamp, scheduler: { ...newGoalScheduler("synthetic-session"), phase: "ready", decision: { kind: "ready", purpose: "kickoff" } } });
  function reader() {
    let pool = new Map([[initial.id, structuredClone(initial)]]);
    let focus: string | null = initial.id;
    const service = new GoalService({
      getFocused: () => focus ? pool.get(focus) ?? null : null,
      setFocused: goal => { if (goal) { pool.set(goal.id, goal); focus = goal.id; } else focus = null; },
      getPool: () => pool, replacePool: value => { pool = value; },
      getFocusedGoalId: () => focus, assignFocusedGoalId: value => { focus = value; },
      focusToken: goalId => ({ goalId, revision: 0 }), isTokenCurrent: token => token.goalId === focus,
      appendFocusEntry: () => {}, onFocusedGoalLost: () => {}, onReconciled: () => {}, onFocusChanged: () => {},
      onDiagnostic: diagnostic => notices.push(diagnostic.message),
    });
    return { service, goal: () => pool.get(initial.id)! };
  }
  const a = reader();
  const core: any = {
    state: { get goal() { return a.goal(); } }, goalService: a.service,
    pi: { events: { on: (name: string, fn: (event: unknown) => void) => { listeners.set(name, fn); return () => listeners.delete(name); } } },
    runtime: { clearContinuationState: () => {}, clearContinuationTimer: () => {}, queueContinuation: () => queued++, markTurnStopped: () => {}, setCheckpoint: () => {} },
    interruption: { isHeld: () => held, resumed: () => {} },
    reconcileFocusedGoalFromDisk: () => a.service.reconcileFocused(ctx), updateUI: () => {}, clearActiveAccounting: () => {},
  };
  const scheduler = new GoalScheduler(core);
  t.after(() => {
    scheduler.shutdown();
    for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    invalidateGoalSettingsCache(); invalidateGoalPoolCache(); rmSync(dir, { recursive: true, force: true });
  });
  return { dir, ctx, scheduler, notices, reader, service: a.service, goal: a.goal, queued: () => queued, aborted: () => aborted,
    disk: () => parseGoalFile(join(dir, a.goal().activePath!))!, hold: (value: boolean) => { held = value; },
    fire: (name: string, event: unknown) => listeners.get(name)!(event),
  };
}

test("scheduler claims once through real storage and rejects an interleaved stale writer", t => {
  const h = fixture(t, { maxAutonomousRuns: 2 });
  const peer = h.reader();
  h.scheduler.restore(h.ctx);
  const first = h.scheduler.claim(h.ctx);
  assert.ok(first?.dispatchId);
  assert.equal(h.disk().scheduler!.used, 1);
  assert.equal(h.disk().scheduler!.phase, "claimed");
  assert.equal(h.scheduler.claim(h.ctx), null);
  let staleMutationRan = false;
  const stale = peer.service.apply(h.ctx, { reconcile: false, mutate: goal => { staleMutationRan = true; goal.scheduler!.used++; return goal; } });
  assert.equal(stale.ok, false);
  assert.match((stale as { message: string }).message, /modified by another process/);
  assert.equal(staleMutationRan, false);
  assert.equal(h.disk().scheduler!.used, 1);
  assert.equal(h.disk().scheduler!.dispatch!.id, first!.dispatchId);
  assert.deepEqual(h.notices, []);
});

for (const limit of [0, 1]) test("scheduler enforces autonomous allowance " + limit, t => {
  const h = fixture(t, { maxAutonomousRuns: limit });
  h.scheduler.restore(h.ctx);
  if (limit > 0) {
    assert.ok(h.scheduler.claim(h.ctx));
    h.scheduler.begin(h.ctx); h.scheduler.settled(h.ctx);
  }
  assert.equal(h.disk().status, "paused");
  assert.equal(h.disk().autoContinue, false);
  assert.equal(h.disk().scheduler!.used, limit);
  assert.match(h.disk().pauseReason!, limit ? /allowance exhausted/ : /disabled/);
  assert.equal(h.scheduler.claim(h.ctx), null);
});

for (const asyncRead of [false, true]) {
  const readPool = asyncRead ? readActiveGoalPoolAsync : readActiveGoalPool;
  const mode = asyncRead ? "async" : "sync";
  test("scheduler rejects malformed persisted snapshot allowance via " + mode, async t => {
    const h = fixture(t);
    h.scheduler.restore(h.ctx); h.scheduler.shutdown();
    const queued = h.queued();
    const expected = structuredClone(h.goal());
    invalidateGoalPoolCache();
    const valid = (await readPool(h.ctx)).get(expected.id)!;
    assert.equal(valid.id, expected.id);
    assert.equal(valid.activePath, expected.activePath);
    assert.deepEqual(valid.scheduler, expected.scheduler);
    const snapshotPath = join(h.dir, ".pi", ".goals-pool-snapshot.json");
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
    snapshot.goals[0].scheduler.used = -1;
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    invalidateGoalPoolCache();
    const loaded = (await readPool(h.ctx)).get(expected.id)!;
    assert.equal(loaded.scheduler!.used, Number.MAX_SAFE_INTEGER);
    assert.equal(loaded.scheduler!.phase, "interrupted");
    h.scheduler.restore(h.ctx);
    assert.equal(h.scheduler.claim(h.ctx), null);
    assert.equal(h.queued(), queued);
    assert.match(h.notices.at(-1)!, /owned by another session/);
  });
  test("snapshot ignores null, invalid and completed entries via " + mode, async t => {
    const h = fixture(t);
    h.scheduler.restore(h.ctx); h.scheduler.shutdown();
    const expected = structuredClone(h.goal());
    const snapshotPath = join(h.dir, ".pi", ".goals-pool-snapshot.json");
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
    snapshot.goals.push(null, {}, { ...snapshot.goals[0], id: "completed", status: "complete" });
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    invalidateGoalPoolCache();
    const loaded = await readPool(h.ctx);
    assert.equal(loaded.size, 1);
    assert.deepEqual(loaded.get(expected.id)!.scheduler, expected.scheduler);
    assert.equal(loaded.get(expected.id)!.activePath, expected.activePath);
    assert.equal(h.service.apply(h.ctx, { mutate: goal => ({ ...goal, objective: "Updated after corrupt snapshot" }) }).ok, true);
    assert.equal(h.disk().objective, "Updated after corrupt snapshot");
  });
}

test("scheduler rejects a checkpoint invalidated by user takeover without renewing allowance", t => {
  const h = fixture(t);
  h.scheduler.restore(h.ctx);
  const first = h.scheduler.claim(h.ctx)!;
  const generation = h.goal().scheduler!.generation;
  h.scheduler.takeover(h.ctx);
  h.scheduler.message(h.ctx, { role: "custom", customType: "pi-goal-event", details: { kind: "checkpoint", version: 3, goalId: h.goal().id, generation, dispatchId: first.dispatchId } });
  assert.equal(h.scheduler.isDenied(), true);
  assert.equal(h.aborted(), 1);
  assert.equal(h.disk().scheduler!.used, 1);
  assert.equal(h.disk().scheduler!.phase, "idle");
});

test("scheduler resumes persisted waits, admits the final poll once and deduplicates wakes", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const h = fixture(t, { strictExecutionContract: true, maxAutonomousRuns: 5 });
  h.scheduler.restore(h.ctx);
  h.scheduler.begin(h.ctx);
  const decision: any = h.scheduler.declare(h.ctx, { kind: "wait", reason: "Synthetic result", deadline: new Date(Date.now() + 60_000).toISOString(), polling: { interval_seconds: 1, max_checks: 1 } });
  assert.equal(decision.terminate, true);
  h.scheduler.settled(h.ctx);
  h.scheduler.shutdown(); h.scheduler.restore(h.ctx);
  assert.equal(h.scheduler.claim(h.ctx), null);
  t.mock.timers.tick(1000);
  assert.ok(h.scheduler.claim(h.ctx));
  assert.equal(h.disk().scheduler!.used, 1);
  assert.equal(h.disk().scheduler!.dispatch!.kind, "check");
  assert.equal(h.disk().scheduler!.wait!.remainingChecks, 0);
  assert.equal(h.scheduler.claim(h.ctx), null);
  h.scheduler.begin(h.ctx);
  const wait = h.goal().scheduler!.wait!;
  const again: any = h.scheduler.declare(h.ctx, { kind: "wait", reason: wait.reason, deadline: new Date(wait.deadline).toISOString(), wait_id: wait.id });
  assert.equal(again.terminate, true);
  const token = h.goal().scheduler!.wait!.token;
  h.scheduler.signal(h.ctx, h.goal().id, "stale-token");
  assert.equal(h.goal().scheduler!.wait!.signalled, false);
  h.scheduler.signal(h.ctx, h.goal().id, token);
  const revision = h.goal().revision;
  h.scheduler.signal(h.ctx, h.goal().id, token);
  assert.equal(h.goal().revision, revision);
  h.scheduler.settled(h.ctx);
  assert.ok(h.scheduler.claim(h.ctx));
  assert.equal(h.disk().scheduler!.dispatch!.kind, "wake");
  assert.equal(h.disk().scheduler!.used, 2);
  h.scheduler.takeover(h.ctx);
  h.scheduler.signal(h.ctx, h.goal().id, token);
  assert.equal(h.disk().scheduler!.phase, "idle");
});

for (const exhausted of [false, true]) test(`scheduler pauses ${exhausted ? "exhausted polling" : "expired waits"} without a dispatch`, t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const h = fixture(t, { strictExecutionContract: true });
  h.scheduler.restore(h.ctx); h.scheduler.begin(h.ctx);
  assert.equal(h.scheduler.declare(h.ctx, { kind: "wait", reason: "Synthetic wait", deadline: new Date(Date.now() + 1000).toISOString() }).terminate, true);
  if (exhausted) h.service.apply(h.ctx, { mutate: goal => { Object.assign(goal.scheduler!.wait!, { intervalMs: 1000, nextCheckAt: Date.now(), remainingChecks: 0 }); return goal; } });
  h.scheduler.settled(h.ctx);
  if (!exhausted) t.mock.timers.tick(1000);
  assert.equal(h.disk().status, "paused");
  assert.match(h.disk().pauseReason!, exhausted ? /check allowance exhausted/ : /deadline reached/);
  assert.equal(h.scheduler.claim(h.ctx), null);
  assert.equal(h.disk().scheduler!.used, 0);
});

test("scheduler holds dispatch during handoff and never replays interrupted claims", t => {
  const h = fixture(t, { maxAutonomousRuns: 1 });
  h.scheduler.restore(h.ctx);
  h.fire("pi:session-handoff:hold", { sessionId: "synthetic-session", held: true });
  assert.equal(h.scheduler.claim(h.ctx), null);
  h.fire("pi:session-handoff:hold", { sessionId: "synthetic-session", held: false });
  h.hold(true); assert.equal(h.scheduler.claim(h.ctx), null); h.hold(false);
  assert.ok(h.scheduler.claim(h.ctx));
  h.scheduler.shutdown(); h.scheduler.restore(h.ctx);
  assert.equal(h.disk().status, "paused");
  assert.equal(h.disk().scheduler!.used, 1);
  assert.match(h.disk().pauseReason!, /interrupted/);
  assert.equal(h.scheduler.claim(h.ctx), null);
});

test("scheduler backs off reasoning-only runs and clears pacing after tool work", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const h = fixture(t, { idleContinuationBackoff: true });
  h.scheduler.restore(h.ctx);
  for (let i = 1; i <= 2; i++) {
    h.scheduler.begin(h.ctx); h.scheduler.settled(h.ctx);
    assert.equal(h.goal().scheduler!.idle!.runs, i);
  }
  assert.equal(h.scheduler.claim(h.ctx), null);
  const queued = h.queued();
  t.mock.timers.tick(29_999); assert.equal(h.queued(), queued);
  t.mock.timers.tick(1); assert.equal(h.queued(), queued + 1);
  assert.ok(h.scheduler.claim(h.ctx));
  h.scheduler.begin(h.ctx); h.scheduler.recordWork(); h.scheduler.settled(h.ctx);
  assert.equal(h.disk().scheduler!.idle, undefined);
  assert.ok(h.scheduler.claim(h.ctx));
});
