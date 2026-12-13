import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { modelRefs } from "./config/state.ts";

export const isMarkedSubagent = () => process.env.PI_SUBAGENT_CHILD === "1";

export const followsSessionExecutor = () => isMarkedSubagent() || !modelRefs.executor;

export const effectiveExecutorRef = (ctx: ExtensionContext) => {
  if (followsSessionExecutor() && ctx.model) {
    return `${ctx.model.provider}/${ctx.model.id}`;
  }

  return modelRefs.executor;
};

export const effectiveExecutorEffort = (ctx: ExtensionContext) =>
  isMarkedSubagent() || !(modelRefs.executor || modelRefs.executorEffort)
    ? ctx.thinkingLevel
    : modelRefs.executorEffort;
