import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { getAdvisorSettings, modelRefs } from "../../config/state.ts";
import type { AdvisorFollowUpPayload } from "../../follow-up.ts";
import {
  advisorModelAccessReason,
  fallbackSameModelAdvisorNotice,
  sameModelAdvisorNotice,
} from "../model-access.ts";
import type { ToolRegistrationContext } from "../types.ts";

export const assertAdvisorModelAccess = (ctx: ExtensionContext) => {
  const accessReason = advisorModelAccessReason(ctx);

  if (accessReason) {
    throw new Error(accessReason);
  }
};

export interface AskAdvisorParams {
  draft?: string;
  followUpTo?: string;
  force?: boolean;
  gitContext?: "none" | "summary" | "full";
  includeTrackedFiles?: string[];
  includeUntracked?: string[];
  question?: string;
}

export const resolveFollowUp = (
  params: AskAdvisorParams,
  session: ToolRegistrationContext["session"]
): { adviceId: string; payload: AdvisorFollowUpPayload } | undefined => {
  if (!params.followUpTo) {
    return undefined;
  }

  if (
    !params.question?.trim() ||
    params.draft !== undefined ||
    params.gitContext !== undefined ||
    params.includeTrackedFiles?.length ||
    params.includeUntracked?.length
  ) {
    throw new Error(
      "Follow-up consultations accept only followUpTo and a non-empty question. Issue a fresh consultation for new context or attachments."
    );
  }

  const cached = session.followUpFor(params.followUpTo);

  if (!cached.payload) {
    throw new Error(
      `Follow-up unavailable for adviceId ${params.followUpTo}: ${cached.reason ?? "the cached payload is unavailable"}. Issue a fresh consultation.`
    );
  }

  return { adviceId: params.followUpTo, payload: cached.payload };
};

export const sameModelNoticeFor = (modelRef: string | undefined) =>
  (modelRef ?? modelRefs.advisor) === modelRefs.advisor
    ? sameModelAdvisorNotice
    : fallbackSameModelAdvisorNotice;

export const skippedSameModelResult = (
  id: string,
  notice: string,
  reservedCalls: Set<string>,
  session: ToolRegistrationContext["session"]
) => {
  session.releaseCall(id);
  reservedCalls.delete(id);

  return {
    content: [{ text: notice, type: "text" as const }],
    details: {
      skipReason: notice,
      text: notice,
    },
    structuredContent: { skipReason: notice, text: notice },
  };
};

export const claimTrackedHandoff = (
  session: ToolRegistrationContext["session"],
  includeTrackedFiles: string[] | undefined
) => {
  if (!includeTrackedFiles?.length) {
    return;
  }

  if (!getAdvisorSettings().trackedFileContent) {
    throw new Error(
      "Tracked file attachments are disabled: enable the global advisorTrackedFileContent setting (Tracked file content in /advisor-settings) and retry."
    );
  }

  if (!session.claimTrackedFiles(includeTrackedFiles)) {
    throw new Error(
      "Tracked file handoff requires a prior Advisor response that explicitly names every requested path and is consumed once."
    );
  }
};
