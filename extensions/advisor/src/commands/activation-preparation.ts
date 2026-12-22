import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  getPersistedModelRefs,
  modelRefs,
  setAdvisorEffortRef,
  setAdvisorFallbackModelRef,
  setAdvisorRef,
  setExecutorEffortRef,
  setExecutorRef,
} from "../config/state.ts";
import { loadConfig } from "../config/storage.ts";
import {
  getAvailableModelRefs,
  getExplicitModelError,
  planActivationModels,
} from "./model-options.ts";
import { selectAdvisorModels } from "./model-picker.ts";
import { notify } from "./runtime.ts";
import type { CommandRuntime } from "./types.ts";

export interface PreparedActivationModels {
  pendingExecutor?: string;
  pickedModels: boolean;
}

export const loadCommandConfig = (ctx: ExtensionContext) => {
  try {
    loadConfig(ctx);

    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify(
      ctx,
      `Advisor command could not load configuration: ${message} Fix advisor.json and retry.`,
      "error"
    );

    return false;
  }
};

export const prepareActivationModels = async (
  runtime: CommandRuntime,
  ctx: ExtensionContext,
  announce: boolean,
  executorOverride: boolean,
  advisorOverride: boolean
): Promise<PreparedActivationModels | undefined> => {
  const persisted = getPersistedModelRefs();
  const availableRefs = getAvailableModelRefs(ctx);
  const availableRefSet = availableRefs ? new Set(availableRefs) : undefined;

  const explicitError =
    getExplicitModelError(
      ctx,
      modelRefs.executor,
      "Executor",
      executorOverride,
      availableRefSet
    ) ??
    getExplicitModelError(
      ctx,
      modelRefs.advisor,
      "Advisor",
      advisorOverride,
      availableRefSet
    );

  if (explicitError) {
    notify(ctx, explicitError, "error");

    return;
  }

  const plan = planActivationModels(
    ctx,
    modelRefs.executor,
    modelRefs.advisor,
    runtime.pendingExecutorModelRef,
    persisted,
    executorOverride,
    advisorOverride,
    availableRefSet
  );

  setExecutorRef(plan.pendingExecutor ?? modelRefs.executor);

  if (!(plan.selectExecutor || plan.selectAdvisor)) {
    return { pendingExecutor: plan.pendingExecutor, pickedModels: false };
  }

  // Always-on startup cannot open an interactive picker, so it leaves the
  // flow disabled until the user selects both models with `/advisor`.
  if (!announce) {
    notify(
      ctx,
      "Advisor models are not configured or available. Run /advisor to choose them.",
      "error"
    );

    return;
  }

  const selection = await selectAdvisorModels(ctx, {
    advisor: advisorOverride || persisted.advisor ? modelRefs.advisor : "",
    advisorEffort: modelRefs.advisorEffort,
    advisorFallbackModel: modelRefs.advisorFallbackModel,
    executor:
      executorOverride || plan.pendingExecutor || persisted.executor
        ? modelRefs.executor
        : "",
    executorEffort: modelRefs.executorEffort,
    selectAdvisor: plan.selectAdvisor,
    selectExecutor: plan.selectExecutor,
    selectFallback: true,
  });

  if (!selection) {
    return;
  }

  setAdvisorRef(selection.advisor);
  setAdvisorFallbackModelRef(selection.advisorFallbackModel);
  setAdvisorEffortRef(selection.advisorEffort);
  setExecutorRef(selection.executor);
  setExecutorEffortRef(selection.executorEffort);

  return { pendingExecutor: plan.pendingExecutor, pickedModels: true };
};
