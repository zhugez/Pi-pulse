import type { Usage } from "@earendil-works/pi-ai";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";

import {
  advisorUsageForPi,
  combineAdvisorAndClassifierUsage,
  snapshotAdvisorUsage,
} from "../../usage.ts";
import type { advisorOutputSchema } from "../advisor-output.ts";
import type { ScreeningOutcome } from "../jev-filter.ts";
import { screeningSkipText } from "../jev-filter.ts";
import { resolveAdvisorRequest } from "../render-common.ts";
import type { AdvisorToolDetails, ToolRegistrationContext } from "../types.ts";

/** Builds the ask_advisor tool result for a successful consultation. */
export const advisorSuccessResponse = (
  result: Awaited<ReturnType<ToolRegistrationContext["consult"]>>,
  question: string | undefined,
  scoutDetails: AdvisorToolDetails["scout"],
  classifierUsage: Usage | undefined
): AgentToolResult<AdvisorToolDetails> => {
  const usage = snapshotAdvisorUsage(result.usage);
  const advisorPiUsage = advisorUsageForPi(result.usage);

  const piUsage = combineAdvisorAndClassifierUsage(
    advisorPiUsage,
    classifierUsage
  );

  const details: AdvisorToolDetails = {
    adviceId: result.adviceId,
    advisor: result.model,
    agentRulesBytes: result.agentRulesBytes,
    draftBytes: result.draftBytes,
    followUp: result.followUp,
    imageBytes: result.imageBytes,
    imageCount: result.imageCount,
    imageOmissions: result.imageOmissions,
    imagePartsSeen: result.imagePartsSeen,
    preferenceBytes: result.preferenceBytes,
    question: resolveAdvisorRequest(question),
    scout: scoutDetails,
    text: result.markdown,
    thinking: result.thinkingText,
    trackedBytes: result.trackedBytes,
    untrackedBytes: result.untrackedBytes,
  };

  if (usage) {
    details.usage = usage;
  }

  const structuredContent: Static<typeof advisorOutputSchema> = {
    adviceId: result.adviceId,
    advisor: result.model,
    followUp: Boolean(result.followUp),
    text: result.markdown,
  };

  if (usage) {
    structuredContent.usage = usage;
  }

  const response: AgentToolResult<AdvisorToolDetails> = {
    content: [
      {
        text: `${result.followUp ? "Advisor follow-up" : "Advisor"} (${result.model})\n\n${result.markdown}`,
        type: "text",
      },
    ],
    details,
    structuredContent,
  };

  if (piUsage) {
    response.usage = piUsage;
  }

  return response;
};

/** Builds the ask_advisor tool result for a consultation screened out by Jev. */
export const screeningSkipResult = (
  screening: Extract<ScreeningOutcome, { decision: "skip" }>,
  classifierUsage: Usage | undefined
): AgentToolResult<AdvisorToolDetails> => {
  const skipText = screeningSkipText(screening);

  const skipped = {
    jev: {
      kind: screening.kind,
      reason: screening.reason,
      skipped: true,
    },
    text: skipText,
  };

  const skipResult: AgentToolResult<AdvisorToolDetails> = {
    content: [{ text: skipText, type: "text" }],
    details: skipped,
    structuredContent: skipped,
  };

  if (classifierUsage) {
    skipResult.usage = classifierUsage;
  }

  return skipResult;
};
