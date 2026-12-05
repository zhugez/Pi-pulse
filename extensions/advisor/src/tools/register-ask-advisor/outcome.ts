import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { notifyHerdrAdvisorFailure } from "../../herdr.ts";
import type { AdvisorSessionState } from "../../session-state.ts";
import { advisorUsageCost } from "../../usage.ts";
import { notifyLocalFailure, updateAdvisorUsageStatus } from "../gate-policy.ts";
import type { ToolRegistrationContext } from "../types.ts";

export const recordAskAdvisorSuccess = (
  ctx: ExtensionContext,
  session: AdvisorSessionState,
  result: Awaited<ReturnType<ToolRegistrationContext["consult"]>>,
  normalizedQuestion: string | undefined
): void => {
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
};

export const recordAskAdvisorFailure = (
  ctx: ExtensionContext,
  session: AdvisorSessionState,
  model: string,
  error: unknown
): void => {
  const message = error instanceof Error ? error.message : String(error);

  session.recordInvocation({
    executionEffect: "continued",
    failure: "provider-error",
    kind: "markdown",
    model,
    trigger: "executor-requested",
  });
  updateAdvisorUsageStatus(ctx, session);
  notifyLocalFailure(ctx, message);
  notifyHerdrAdvisorFailure("Advisor consultation failed", message);
};
