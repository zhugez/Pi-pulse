import { goalStorageContext, type GoalStorageContext } from "./storage/goal-root.ts";
import { commandHint } from "./goal-controls.ts";
import { cacheGoalHistory } from "./goal-prompt-cache.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { GOAL_EVENT_ENTRY, assistantTurnTokens, extractGoalIdFromInjectedMessage, goalEventMessageId, hasAbortedAssistantMessage, hasErrorAssistantMessage, hasNetworkErrorAssistantMessage, isAbortedAssistantMessage, isErrorAssistantMessage, isMeaningfulProgressToolCall } from "./goal-format.ts";
import { invalidateGoalLedgerCache } from "./goal-ledger.ts";
import { shouldArmPostCompactReminder } from "./goal-policy.ts";
import { loadGoalSettings, invalidateGoalSettingsCache } from "./goal-settings.ts";
import { asRecord, nowIso, type AssistantMessageLike } from "./goal-record.ts";
import { goalSelectorLabel, otherOpenGoalCount } from "./goal-pool.ts";
import { invalidateGoalPoolCache } from "./storage/goal-files.ts";
import { consumeOracleFollowupMarker, hasPendingOracleAdviceForFocusedGoal } from "./goal-oracle.ts";
import { LiveTailRetention } from "./goal-live-retention.ts";
import { hasActiveDraft, rehydrateDraft } from "./goal-drafting.ts";
import { syncTerminalInputPause } from "./goal-widget.ts";
import type { GoalCore } from "./goal-state.ts";
import { filterGoalSessionContext, isStaleExtensionContextError } from "./goal-session-safety.ts";
import { registerGoalContext } from "./goal-context.ts";
import { archiveDeferredCompletedGoal } from "./goal-events/archive-completed.ts";
import { compactGoalCheckpointContext } from "./goal-events/checkpoint-context.ts";
import { currentGoalContextParts } from "./goal-events/goal-context-parts.ts";

export { compactGoalCheckpointContext } from "./goal-events/checkpoint-context.ts";

/**
 * The goal extension's lifecycle event handlers (context, turn_start,
 * tool_call, tool_execution_end, turn_end, message_end, session_start,
 * session_before_compact, session_compact, session_tree, before_agent_start,
 * agent_end, agent_settled, session_shutdown). All state flows through the
 * GoalCore.
 */
export function registerGoalEvents(core: GoalCore): void {
	const { pi } = core;
	// Transients are keyed per session: the context hook of session B must never
	// overwrite the set that session A's provider request will consume.
	const liveRetention = new LiveTailRetention();
	const sessionKeyFor = (ctx?: ExtensionContext): string =>
		ctx?.sessionManager?.getSessionId?.() ? JSON.stringify([ctx.sessionManager.getSessionId(), ctx.model?.provider, ctx.model?.id]) : "unidentified";
 type SessionOwner = {ctx: ExtensionContext; manager: ExtensionContext["sessionManager"]; storage: GoalStorageContext; keys: Set<string>};
 let session: SessionOwner | undefined;
 const contexts = new WeakMap<object, SessionOwner>();
 const leases = new Map<string, SessionOwner>();
 pi.on("before_provider_request", (event, ctx) => {
  if (ctx && contexts.has(ctx) && contexts.get(ctx) !== session) return;
  try {
   if (session && ctx && ctx.sessionManager !== session.manager) return;
   return cacheGoalHistory(event.payload, liveRetention.contents(sessionKeyFor(ctx)));
  }
  catch (error) { if (!isStaleExtensionContextError(error)) throw error; }
 });
	let continuationAfterSettleFor: string | null = null;
	let networkErrorRecoveryAfterSettleFor: string | null = null;

	registerGoalContext(pi, (input, ctx) => {
		const filtered = filterGoalSessionContext(input);
		const messages = compactGoalCheckpointContext(filtered ?? input, core.state.goal) ?? filtered;
		const base = messages ?? input;
  if (contexts.has(ctx) && contexts.get(ctx) !== session) return messages;
  try {if (session && ctx.sessionManager !== session.manager) return messages;}
  catch (error) {if (isStaleExtensionContextError(error)) return messages; throw error;}
  // Reassert startup rejection only for the current host's provider boundary.
  if (core.scheduler.isDenied()) ctx.abort?.();
  if (session) contexts.set(ctx, session);
		const sessionKey = sessionKeyFor(ctx);
  if (session) {
   leases.set(sessionKey, session);
   session.keys.add(sessionKey);
   if (leases.size > 16) leases.delete(leases.keys().next().value!);
   if (session.keys.size > 16) session.keys.delete(session.keys.values().next().value!);
  }
		if (sessionKey === "unidentified") liveRetention.clear(sessionKey);
		const parts = currentGoalContextParts(core, ctx);
		if (parts) {
			// Retain previously sent tails verbatim at their anchors so this
			// request extends the previous one instead of displacing its tail.
			// Only genuinely new state/counters content is appended.
			const { messages: retained } = liveRetention.apply(sessionKey, base, { state: parts.state, counters: parts.counters });
			return retained;
		}
		liveRetention.clear(sessionKey);
		return messages;
	});

	pi.on("agent_start", async (_event, ctx) => { core.scheduler.begin(ctx); });
	pi.on("message_start", async (event, ctx) => { core.scheduler.message(ctx, event.message); });
	pi.on("turn_start", async (_event, ctx) => {
		if (core.scheduler.isDenied()) return;
		core.scheduler.turn(ctx);
		// Per-turn flag resets (#4 + C9 fix).
		core.advanceTurnSeq();
		core.goalWorkToolCalledThisTurn = false;
		core.beginAccounting();
		core.goalService.beginTurn(ctx, core.focusedGoalId); // P1-3 transaction buffer
		core.touchGoalActivity(); // F5
		core.updateUI(ctx);
	});

	// #4 + C9 fix + Phase 5 C3: gate in-turn tool calls based on lifecycle state.
	pi.on("tool_call", async (event, ctx) => {
		const stoppedGoalId = core.currentTurnStoppedGoalId();
		if (core.scheduler.isDenied()) return { block: true, reason: `Stale goal dispatch; use ${commandHint("goal-resume", core.loadedCommands)}.` };
		// Post-stop in-turn block: after update_goal / set_goal_tasks (or a user
		// lifecycle command) fires in this turn, block all subsequent tool calls
		// except read-only inspection.
		if (stoppedGoalId !== null && core.runtime.isStaleCheckpointBlocked(event.toolName)) {
			return {
				block: true,
				reason: `The goal was already stopped earlier in this turn (goalId=${stoppedGoalId}). ` +
					`Do not call more tools; end the turn with a brief summary and yield to the user.`,
			};
		}
		// Stale checkpoint guard: if the turn was triggered by a queued continuation
		// for a goal that is no longer active/autoContinue, block work tools.
		const checkpointGoalId = core.runtime.getCheckpointGoalId();
		if (checkpointGoalId !== null && !core.isActionableContinuationGoal(checkpointGoalId) && core.isStaleCheckpointBlockedToolCall(event.toolName)) {
			// Block the tool call with a stale-checkpoint message.
			return {
				block: true,
				reason: `Cannot call ${event.toolName}: the goal checkpoint that triggered this turn is no longer active. ` +
					`Goal ${checkpointGoalId} has been paused, cleared, or replaced. ` +
					`End the turn with a brief summary and yield to the user.`,
			};
		}
		// Track Oracle work attempts; this does not authorize scheduling.
		if (isMeaningfulProgressToolCall(event.toolName, event.input)) {
			core.goalWorkToolCalledThisTurn = true;
			// Goal mutations are measured by content changes at settlement. A
			// ready declaration or an unchanged task update is only bookkeeping.
			if (event.toolName !== "update_goal" && event.toolName !== "update_goal_task") core.scheduler.recordWork();
			// Issue #26: record a meaningful work attempt against armed Oracle
			// advice. get_goal / echo-only reads are excluded upstream by
			// isMeaningfulProgressToolCall.
			const focusedId = core.focusedGoalId;
			if (focusedId && hasPendingOracleAdviceForFocusedGoal(focusedId)) {
				const armed = consumeOracleFollowupMarker(focusedId);
				if (armed) {
					try {
						core.goalService.appendEvents(ctx, [{
							type: "oracle_followup_attempted",
							goalId: armed.goalId,
							fingerprint: armed.fingerprint,
							adviceId: armed.adviceId,
							firstToolName: event.toolName,
							at: nowIso(),
						}]);
					} catch { /* best-effort ledger append */ }
				}
			}
		}
		return;
	});

	pi.on("tool_execution_end", async (_event, ctx) => {
		if (core.scheduler.isDenied()) return;
		core.touchGoalActivity(); // F5
		core.accountProgress(ctx);
	});

	pi.on("turn_end", async (event, ctx) => {
		if (core.scheduler.isDenied()) return;
		const message = event.message as AssistantMessageLike;
		const tokens = assistantTurnTokens(message);
		core.touchGoalActivity(); // F5
		core.accountProgress(ctx, { completedTurnTokens: tokens });
		core.interruption.finishTurn(ctx);

		if (isAbortedAssistantMessage(message)) {
			// Pause only on a genuine user abort (signal fired). A provider- or
			// transport-side abort without the signal routes into recovery via
			// agent_end instead of stranding the goal.
			if (ctx.signal?.aborted && !core.interruption.ignoreAbort() && !core.interruption.isHeld()) core.pauseActiveGoal(ctx);
			return;
		}
		// Provider failures are not completed work: do not turn one failed turn
		// into an unbounded auto-continue retry storm. Keep the display
		// reconciled (and accounting already ran above), but never queue a
		// continuation for an error turn (danim47c pattern).
		if (isErrorAssistantMessage(message)) {
			core.refreshGoalDisplayFromDisk(ctx);
			core.updateUI(ctx);
			return;
		}
		core.refreshGoalDisplayFromDisk(ctx);

		archiveDeferredCompletedGoal(core, ctx);

		core.goalService.endTurn(ctx); // P1-3: single flush (lock + write + ledger batch)
	});

	pi.on("message_end", async (event, ctx) => {
		// Signal-aware: see turn_end — only user aborts pause; provider-side
		// aborts are handled by agent_end's recovery path.
		if (!core.scheduler.isDenied() && isAbortedAssistantMessage(event.message) && ctx.signal?.aborted && !core.interruption.ignoreAbort() && !core.interruption.isHeld()) core.pauseActiveGoal(ctx);
		const raw = asRecord(event.message);
		if (raw?.role === "custom" && raw.customType === GOAL_EVENT_ENTRY && raw.display !== false) {
			return { message: { ...event.message, display: false } as typeof event.message };
		}
	});

 /** Detach first; every local cleanup runs even when host or persistence throws. */
 function teardown(ctx: ExtensionContext): void {
  const outgoing = session;
  session = undefined;
  core.sessionOwner = null;
  let failure: unknown;
  const run = (action: () => void) => {
   try {action();} catch (error) {if (!isStaleExtensionContextError(error)) failure ??= error;}
  };
  run(() => core.invalidateSession());
  continuationAfterSettleFor = null;
  networkErrorRecoveryAfterSettleFor = null;
  run(() => core.interruption.settled());
  run(() => core.interruption.reset());
  run(() => core.auditMessages.clear());
  run(() => core.scheduler.shutdown());
  if (outgoing) run(() => core.accountProgress(outgoing.ctx));
  run(() => core.goalService.endSession(outgoing?.storage));
  run(() => core.clearContinuationState());
  run(() => core.clearActiveAccounting());
  run(() => core.stopAuditAnimation());
  run(() => core.clearAuditResult());
  core.auditProgress = null;
  core.goalModalDepth = 0;
  const unsubscribe = core.terminalInputUnsubscribe;
  core.terminalInputUnsubscribe = null;
  run(() => unsubscribe?.());
  if (outgoing && core.state.goal) run(() => {core.goalService.persist(outgoing.storage);});
  run(() => core.clearGoalWidget(outgoing?.ctx ?? ctx));
  if (outgoing) for (const key of outgoing.keys) {
   if (leases.get(key) !== outgoing) continue;
   liveRetention.clear(key);
   leases.delete(key);
  }
  if (failure) throw failure;
 }

 async function startSession(event: {reason?: string}, ctx: ExtensionContext): Promise<void> {
  teardown(ctx);
  try {
   const owner: SessionOwner = {ctx, manager: ctx.sessionManager, storage: goalStorageContext(ctx), keys: new Set()};
   session = owner;
   core.sessionOwner = owner;
   contexts.set(ctx, owner);
   invalidateGoalSettingsCache();
   invalidateGoalPoolCache();
   invalidateGoalLedgerCache();
   await core.loadState(ctx);
   if (session !== owner) return;
   if (ctx.hasUI) ctx.ui.setStatus("goal-interrupt", undefined);
   if (core.controlWarnings?.length) ctx.ui.notify(`Goal command settings were not applied: ${core.controlWarnings.join(" ")} Open /goal-settings controls to correct them.`, "warning");
   rehydrateDraft(core, ctx);
   syncTerminalInputPause(core, ctx);
		if (event.reason === "resume" && !core.state.goal && !core.hasExplicitSessionFocus && otherOpenGoalCount(core.goalsById, null) > 1 && ctx.hasUI) {
			// Prompt the user to pick which open goal to focus (mirrors /goal-focus).
			const open = core.openGoals();
			const labels = open.map((item) => goalSelectorLabel(item, core.focusedGoalId));
			const byLabel = new Map(labels.map((label, index) => [label, open[index]?.id]));
			core.enterGoalModal();
			try {
				const selected = await ctx.ui.select("Focus open goal", labels);
				const selectedId = selected ? byLabel.get(selected) : undefined;
				if (selectedId && session === owner) {
					core.setFocusedGoalId(selectedId, ctx, "selected");
					core.armFocusedContinuation(ctx);
				}
			} finally {
				if (session === owner) core.exitGoalModal();
			}
		}
		if (session !== owner) return;
		// Codex behavior: prompt before reactivating a paused goal on resume.
		if (event.reason === "resume" && core.state.goal?.status === "paused" && ctx.hasUI) {
			const current = core.state.goal;
			const shouldResume = await ctx.ui.confirm("Resume paused goal?", `Goal: ${current.objective}`);
			if (shouldResume && session === owner) {
				core.scheduler.resume(ctx);
			}
		}
   if (session !== owner) return;
   core.beginAccounting();
   core.scheduler.restore(ctx);
  } catch (error) {if (!isStaleExtensionContextError(error)) throw error;}
 }
 pi.on("session_start", startSession);

	pi.on("session_before_compact", async (_event, ctx) => {
		core.accountProgress(ctx);
	});

	pi.on("session_compact", async (_event, ctx) => {
		core.goalService.flushTurn(ctx); // P1-3: persist any buffered transaction before reload
		if (core.state.goal) core.persist(ctx);
		core.beginAccounting();
		// Arm a deterministic compaction summary for the next agent turn.
		// This replaces the generic reminder with artifact-backed state.
		if (shouldArmPostCompactReminder(core.state.goal)) {
			core.runtime.armPostCompactReminder();
		}
		core.queueContinuation(ctx, true);
	});

	pi.on("session_compact_failed", async (event, ctx) => {
		// `session_before_compact` already charged progress to the goal, so
		// flush the buffered transaction and persist first. Otherwise the goal
		// record and the ledger can disagree about a compaction that never
		// happened.
		core.goalService.flushTurn(ctx);
		if (core.state.goal) core.persist(ctx);
		if (event.aborted || !core.state.goal) return;
		const detail = event.errorMessage ? `: ${event.errorMessage}` : "";
		ctx.ui.notify(
			`Goal context compaction failed (${event.reason})${detail}. The goal stays active; retry with /compact or keep working.`,
			"warning",
		);
	});

 pi.on("session_tree", (_event, ctx) => startSession({}, ctx));

	pi.on("before_agent_start", async (event, ctx) => {
		core.advanceTurnSeq();
  if (!hasActiveDraft(core)) core.installGoalToolProfile(!loadGoalSettings(ctx.cwd).disableTasks);
		const incomingGoalId = event.messageType === "custom"
			? goalEventMessageId(event.message) : extractGoalIdFromInjectedMessage(event.prompt ?? "");
		if (event.messageType !== "custom" && !incomingGoalId) core.interruption.continueWithUser(ctx);

		// If this turn was triggered by a hidden goal checkpoint that no longer
		// matches the active goal, abort the whole turn instead of letting the
		// model act on a stale instruction.
		if (incomingGoalId !== null) {
			// Reconcile from disk to pick up any external state changes before
			// evaluating whether the checkpoint is actionable.
			core.reconcileFocusedGoalFromDisk(ctx);
			core.runtime.setCheckpoint(incomingGoalId);
			// This can be the hidden checkpoint dispatched by the network-error
			// timer. Clear ordinary continuation bookkeeping but retain the
			// consecutive recovery count for a later failed retry.
			core.clearContinuationState(false);
			if (!core.isActionableContinuationGoal(incomingGoalId)) {
				try {
					core.scheduler.rejectCheckpoint(ctx);
				} catch {}
				core.updateUI(ctx);
				return;
			}
			core.runtime.setCheckpoint(null);
		} else {
			// A user-driven turn — clear any queued continuation so we don't
			// double-fire after the user's own message returns. Also reset the
			// autoContinue nudge state so the user always gets a fresh chain.
			core.runtime.setCheckpoint(null);
			core.clearContinuationState();
			networkErrorRecoveryAfterSettleFor = null;
		}

		core.reconcileFocusedGoalFromDisk(ctx);
		core.runningGoalId = core.state.goal?.status === "active" ? core.state.goal.id : null;
	});

	pi.on("agent_end", async (event, ctx) => {
		const endedGoalId = core.runningGoalId;
		core.runningGoalId = null;
		continuationAfterSettleFor = null;
		networkErrorRecoveryAfterSettleFor = null;
		if (core.scheduler.isDenied()) return;

		// Account for any tokens from aborted in-flight assistant messages so
		// they are not silently lost (but charge them to the original goal).
		const abortedTokens = event.messages
			.filter(isAbortedAssistantMessage)
			.reduce((sum, message) => sum + assistantTurnTokens(message), 0);
		if (abortedTokens > 0 && endedGoalId && core.state.goal?.id === endedGoalId) {
			core.accountProgress(ctx, { completedTurnTokens: abortedTokens });
		}

		// Keep any prior recovery attempt while Pi finishes its own automatic
		// retries. A user-driven path resets it through the default argument.
		core.runtime.clearContinuationState(false);
		if (!core.state.goal || core.state.goal.status !== "active" || !core.state.goal.autoContinue) return;
		if (endedGoalId && core.state.goal.id !== endedGoalId) return;
		if (!core.reconcileFocusedGoalFromDisk(ctx)) return;
		// A genuine user abort pauses the goal. An assistant message with
		// stopReason "aborted" WITHOUT a user abort signal is a provider- or
		// transport-side termination (e.g. after Pi exhausts its retries) —
		// pausing there stranded goals during outages, so it routes into the
		// same bounded recovery as classified transient errors instead.
		if (core.interruption.isHeld() || core.interruption.ignoreAbort()) return;
		if (ctx.signal?.aborted) {
			if (!core.interruption.ignoreAbort() && !core.interruption.isHeld()) core.pauseActiveGoal(ctx);
			return;
		}
		// Provider failures are not completed work: persist and refresh the
		// display, but never queue a continuation for a run whose messages
		// include an assistant error (danim47c pattern).
		if (hasNetworkErrorAssistantMessage(event.messages) || hasAbortedAssistantMessage(event.messages)) {
			core.persist(ctx);
			core.updateUI(ctx);
			networkErrorRecoveryAfterSettleFor = core.state.goal.id;
			return;
		}
		if (hasErrorAssistantMessage(event.messages)) {
			core.persist(ctx);
			core.updateUI(ctx);
			return;
		}
		core.runtime.clearNetworkErrorBackoff();
		core.persist(ctx);
		core.updateUI(ctx);
		// agent_end runs before pi finishes retries, compaction, terminating-tool
		// settlement, and queued messages. Starting the continuation timer here
		// can poll a stale busy context. agent_settled is the first point where
		// Pi guarantees no automatic work remains.
		continuationAfterSettleFor = core.state.goal.id;
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (!core.auditMessages.flush(ctx, pi)) return;
		const goalId = continuationAfterSettleFor;
		continuationAfterSettleFor = null;
		const networkErrorGoalId = networkErrorRecoveryAfterSettleFor;
		networkErrorRecoveryAfterSettleFor = null;
		if (core.scheduler.isDenied()) {
			core.runningGoalId = null;
			core.runtime.setCheckpoint(null);
			core.scheduler.settled(ctx, false);
			return;
		}
		const resumedInterruptedTurn = core.interruption.ignoreAbort() && !core.interruption.isHeld();
		// Startup cancellation may leave no assistant message or request signal.
		if (event.aborted) {
			const abortedGoalId = goalId ?? networkErrorGoalId ?? core.runningGoalId;
			core.runningGoalId = null;
			if (abortedGoalId && !core.interruption.ignoreAbort(abortedGoalId) && !core.interruption.isHeld(abortedGoalId) && core.state.goal?.id === abortedGoalId && core.state.goal.status === "active") core.pauseActiveGoal(ctx);
			core.scheduler.settled(ctx, false);
			core.interruption.settled();
			if (resumedInterruptedTurn) core.scheduler.schedule(ctx);
			return;
		}
		core.interruption.settled();
		core.scheduler.settled(ctx, !!goalId && core.isActionableContinuationGoal(goalId));
		if (resumedInterruptedTurn) core.scheduler.schedule(ctx);
		if (goalId && core.isActionableContinuationGoal(goalId)) return;
		if (!networkErrorGoalId || !core.isActionableContinuationGoal(networkErrorGoalId)) return;
		const recovery = loadGoalSettings(ctx.cwd).networkRecovery;
		const policy = recovery
			? { maxAttempts: recovery.maxAttempts, maxDelayMs: recovery.maxDelayMs }
			: undefined;
		const plan = core.runtime.scheduleNetworkErrorRetry(ctx, core.state.goal!, policy);
		if (plan) {
			const cap = plan.maxAttempts > 0 ? `/${plan.maxAttempts}` : ", unbounded";
			ctx.ui.notify(
				`Provider network error. Retrying the goal in ${Math.round(plan.delayMs / 1000)}s (recovery ${plan.attempt}${cap}).`,
				"warning",
			);
			return;
		}
		// Only reachable under a configured bounded cap (maxAttempts > 0).
		ctx.ui.notify(
			"Provider network errors persisted after all recovery attempts. The goal remains active; resume it when the provider is healthy.",
			"warning",
		);
	});

 pi.on("session_shutdown", async (_event, ctx) => {
  // A delayed shutdown of a previously observed owner cannot touch its successor.
  if (contexts.has(ctx) && contexts.get(ctx) !== session) return;
  try {if (session && ctx.sessionManager !== session.manager) return;}
  catch (error) {
   if (!isStaleExtensionContextError(error)) throw error;
   if (session && contexts.get(ctx) !== session) {
    // An unseen stale callback cannot retire an owner whose host is still live.
    try {session.ctx.sessionManager; return;}
    catch (ownerError) {if (!isStaleExtensionContextError(ownerError)) throw ownerError;}
   }
  }
  teardown(ctx);
 });
}
