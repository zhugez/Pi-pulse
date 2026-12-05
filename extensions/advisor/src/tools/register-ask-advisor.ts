import type { Usage } from "@earendil-works/pi-ai";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

import {
  advisorRef,
  getAdvisorMaxCallsPerSession,
  isSimpleMode,
} from "../config/state.ts";
import { loadConfig } from "../config/storage.ts";
import type { AdvisorFollowUpPayload } from "../follow-up.ts";
import { notifyHerdrAdvisorFailure } from "../herdr.ts";
import {
  ADVISOR_STREAM_UPDATE_INTERVAL_MS,
  createCoalescedUpdate,
} from "../model-stream.ts";
import { advisorUsageCost } from "../usage.ts";
import { advisorOutputSchema } from "./advisor-output.ts";
import { assertAdvisorFollowUpPrivacy } from "./consultation.ts";
import { notifyLocalFailure, updateAdvisorUsageStatus } from "./gate-policy.ts";
import { normalizeScreeningQuestion } from "./jev-filter.ts";
import { sameModelAdvisorDisabled } from "./model-access.ts";
import {
  assertAdvisorModelAccess,
  claimTrackedHandoff,
  resolveFollowUp,
  sameModelNoticeFor,
  skippedSameModelResult,
} from "./register-ask-advisor/guards.ts";
import {
  ASK_ADVISOR_DESCRIPTION,
  ASK_ADVISOR_PROMPT_GUIDELINES,
  ASK_ADVISOR_PROMPT_SNIPPET,
  askAdvisorParameters,
} from "./register-ask-advisor/parameters.ts";
import {
  advisorSuccessResponse,
  screeningSkipResult,
} from "./register-ask-advisor/response.ts";
import { renderAdvisorResult } from "./render-advisor-result.ts";
import {
  renderAdvisorCallBox,
  resolveAdvisorRequest,
} from "./render-common.ts";
import { scoutDetailsFromEvent } from "./scout-status.ts";
import type {
  AdvisorToolContext,
  AdvisorToolDetails,
  ToolRegistrationContext,
} from "./types.ts";

export const registerAskAdvisorTool = ({
  consult: requestAdvisor,
  herdrActivity,
  pi,
  reservedCalls,
  screen,
  session,
}: ToolRegistrationContext): void => {
  pi.registerTool({
    description: ASK_ADVISOR_DESCRIPTION,
    async execute(_id, params, signal, onUpdate, ctx) {
      let followUp:
        | { adviceId: string; payload: AdvisorFollowUpPayload }
        | undefined;

      try {
        loadConfig(ctx);
        followUp = resolveFollowUp(params, session);

        if (followUp) {
          assertAdvisorFollowUpPrivacy(followUp.payload, ctx);
        }

        const modelRef = followUp?.payload.model;

        if (sameModelAdvisorDisabled(ctx, ctx.model, modelRef)) {
          return skippedSameModelResult(
            _id,
            sameModelNoticeFor(modelRef),
            reservedCalls,
            session
          );
        }

        assertAdvisorModelAccess(ctx);
      } catch (error) {
        session.releaseCall(_id);
        reservedCalls.delete(_id);
        throw error;
      }

      let classifierUsage: Usage | undefined;
      const simpleMode = isSimpleMode();

      if (
        !simpleMode &&
        !session.reserveCall(_id, getAdvisorMaxCallsPerSession())
      ) {
        throw new Error("Advisor call budget exhausted for this session.");
      }

      if (simpleMode) {
        session.releaseCall(_id);
        reservedCalls.delete(_id);
      } else {
        reservedCalls.add(_id);
      }

      let normalizedQuestion: string | undefined;

      try {
        if (
          !simpleMode &&
          !session.canConsult(getAdvisorMaxCallsPerSession(), _id)
        ) {
          throw new Error("Advisor call budget exhausted for this session.");
        }

        // The Jev screening seam sits before the handoff claim: a skipped call
        // consumes neither the one-shot handoff nor the budget.
        normalizedQuestion = normalizeScreeningQuestion(
          resolveAdvisorRequest(params.question)
        );

        const screening = await screen(ctx, session, {
          draft: params.draft,
          force: params.force,
          question: resolveAdvisorRequest(params.question),
          signal,
        });

        classifierUsage = screening.usage;

        if (screening.decision === "skip") {
          session.releaseCall(_id);
          reservedCalls.delete(_id);

          return screeningSkipResult(screening, classifierUsage);
        }

        if (sameModelAdvisorDisabled(ctx, ctx.model, followUp?.payload.model)) {
          return skippedSameModelResult(
            _id,
            sameModelNoticeFor(followUp?.payload.model),
            reservedCalls,
            session
          );
        }

        if (
          !simpleMode &&
          !session.canConsult(getAdvisorMaxCallsPerSession(), _id)
        ) {
          throw new Error("Advisor call budget exhausted for this session.");
        }

        claimTrackedHandoff(session, params.includeTrackedFiles);

        if (!simpleMode) {
          session.consumeCall(_id);
          reservedCalls.delete(_id);
          session.resetTurnsSinceConsultation();
        }
      } catch (error) {
        session.releaseCall(_id);
        reservedCalls.delete(_id);
        throw error;
      }

      const runConsultation = async () => {
        let scoutDetails: AdvisorToolDetails["scout"];

        const coalescedUpdate = createCoalescedUpdate(
          (update: Parameters<NonNullable<typeof onUpdate>>[0]) =>
            onUpdate?.(update),
          ADVISOR_STREAM_UPDATE_INTERVAL_MS
        );

        const flushUpdate = () => {
          const result = coalescedUpdate.flush();

          if (result.failed) {
            throw result.error;
          }
        };

        const finishHerdrActivity = herdrActivity.start();

        try {
          const result = await requestAdvisor(
            ctx,
            resolveAdvisorRequest(params.question),
            signal,
            (t, tx) =>
              coalescedUpdate.update({
                content: [{ text: tx, type: "text" }],
                details: {
                  advisor: followUp?.payload.model ?? advisorRef,
                  followUp: Boolean(followUp),
                  question: resolveAdvisorRequest(params.question),
                  scout: scoutDetails,
                  text: tx,
                  thinking: t,
                },
              }),
            "executor-requested",
            // "none" is the model declining repository context for this call.
            params.gitContext === "none" ? "off" : params.gitContext,
            params.draft,
            params.includeUntracked,
            params.includeTrackedFiles,
            (event) => {
              scoutDetails = scoutDetailsFromEvent(event, scoutDetails);
              coalescedUpdate.update({
                content: [{ text: scoutDetails.text ?? "", type: "text" }],
                details: {
                  advisor: followUp?.payload.model ?? advisorRef,
                  followUp: Boolean(followUp),
                  question: resolveAdvisorRequest(params.question),
                  scout: scoutDetails,
                },
              });
            },
            _id,
            followUp,
            (adviceId, payload, replacesAdviceId) =>
              session.captureFollowUp(adviceId, payload, replacesAdviceId)
          );

          flushUpdate();
          session.issueAdvice(
            result.adviceId,
            result.markdown,
            result.trigger,
            Boolean(result.draftBytes),
            normalizedQuestion
          );
          session.recordInvocation({
            cost: advisorUsageCost(result.usage),
            executionEffect: "continued",
            followUp: result.followUp,
            kind: "markdown",
            model: result.model,
            trigger: "executor-requested",
            usage: result.usage,
          });

          updateAdvisorUsageStatus(ctx, session);

          return advisorSuccessResponse(
            result,
            params.question,
            scoutDetails,
            classifierUsage
          );
        } catch (error) {
          // Publish the latest partial state before surfacing a provider or
          // execution error. A failure from the UI sink must not replace the
          // original error because this path is also used for provider failures.
          coalescedUpdate.flush();

          const message =
            error instanceof Error ? error.message : String(error);

          session.recordInvocation({
            executionEffect: "continued",
            failure: "provider-error",
            kind: "markdown",
            model: followUp?.payload.model ?? advisorRef,
            trigger: "executor-requested",
          });
          updateAdvisorUsageStatus(ctx, session);
          notifyLocalFailure(ctx, message);
          notifyHerdrAdvisorFailure("Advisor consultation failed", message);
          throw error;
        } finally {
          finishHerdrActivity();
          coalescedUpdate.cancel();
        }
      };

      return runConsultation();
    },
    label: "Ask Advisor",
    name: "ask_advisor",
    outputSchema: advisorOutputSchema,
    parameters: askAdvisorParameters,
    promptGuidelines: ASK_ADVISOR_PROMPT_GUIDELINES,
    promptSnippet: ASK_ADVISOR_PROMPT_SNIPPET,
    renderCall(args, theme) {
      return renderAdvisorCallBox(
        args.question?.trim(),
        theme,
        Boolean(args.followUpTo)
      );
    },
    renderResult(result, options, theme, context) {
      // SAFETY: this tool's execute() only returns AdvisorToolDetails-shaped details.
      return renderAdvisorResult(
        result as AgentToolResult<AdvisorToolDetails>,
        options,
        theme,
        context as AdvisorToolContext
      );
    },
    renderShell: "self",
  });
};
