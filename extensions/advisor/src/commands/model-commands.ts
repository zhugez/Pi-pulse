import {
  getPersistedModelRefs,
  modelRefs,
  setAdvisorEffortRef,
  setAdvisorFallbackModelRef,
  setAdvisorRef,
  setExecutorEffortRef,
  setExecutorRef,
} from "../config/state.ts";
import { saveConfig } from "../config/storage.ts";
import { loadCommandConfig } from "./activation-preparation.ts";
import { activateAdvisor } from "./activation.ts";
import { selectAdvisorModels } from "./model-picker.ts";
import {
  EXECUTOR_FOLLOWS_SESSION_MODEL,
  FALLBACK_ADVISOR_MODEL_DISABLED,
} from "../ui/types.ts";
import type { CommandRuntime } from "./types.ts";

const menuRow = (label: string, model: string, effort?: string) =>
  `${label.padEnd(10)}${model}${effort ? ` · ${effort}` : ""}`;

export const registerModelCommands = (runtime: CommandRuntime) => {
  runtime.pi.registerCommand("advisor", {
    description:
      "Enable the Executor/Advisor flow and switch to the configured or explicitly selected Executor model; accepts contextMaxChars=N",
    handler: (args, ctx) => activateAdvisor(runtime, args, ctx),
  });

  runtime.pi.registerCommand("advisor-models", {
    description:
      "Change the Executor, Advisor, or fallback model and its reasoning level",
    handler: async (_args, ctx) => {
      if (!(loadCommandConfig(ctx) && ctx.hasUI)) {
        return;
      }

      let savedTo: string | undefined;

      for (;;) {
        const persisted = getPersistedModelRefs();
        const advisor = persisted.advisor ? modelRefs.advisor : "";

        // When `/model` was used before activation, show that session choice as
        // the Executor's current option instead of making the persisted Executor
        // look like the active selection.
        const executor =
          runtime.pendingExecutorModelRef ??
          (persisted.executor ? modelRefs.executor : "");

        const executorRow = menuRow(
          "Executor",
          executor || EXECUTOR_FOLLOWS_SESSION_MODEL,
          modelRefs.executorEffort
        );

        const advisorRow = menuRow(
          "Advisor",
          advisor || "Not configured",
          modelRefs.advisorEffort
        );

        const fallbackRow = menuRow(
          "Fallback",
          modelRefs.advisorFallbackModel ?? FALLBACK_ADVISOR_MODEL_DISABLED
        );

        const row = await ctx.ui.select("Advisor models", [
          executorRow,
          advisorRow,
          fallbackRow,
        ]);

        if (row === undefined) {
          break;
        }

        const selectExecutor = row === executorRow;
        const selectAdvisor = row === advisorRow;

        const selection = await selectAdvisorModels(ctx, {
          advisor,
          advisorEffort: modelRefs.advisorEffort,
          advisorFallbackModel: modelRefs.advisorFallbackModel,
          executor,
          executorEffort: modelRefs.executorEffort,
          selectAdvisor,
          selectExecutor,
          selectFallback: row === fallbackRow,
        });

        if (!selection) {
          continue;
        }

        if (selectExecutor) {
          setExecutorRef(selection.executor);
          setExecutorEffortRef(selection.executorEffort);
          runtime.pendingExecutorModelRef = undefined;
        } else if (selectAdvisor) {
          setAdvisorRef(selection.advisor);
          setAdvisorEffortRef(selection.advisorEffort);
        }

        // The runtime rejects a fallback that equals the primary Advisor.
        setAdvisorFallbackModelRef(
          selection.advisorFallbackModel === selection.advisor
            ? undefined
            : selection.advisorFallbackModel
        );

        savedTo = saveConfig(ctx, {
          persistAdvisor: selectAdvisor,
          persistExecutor: selectExecutor,
        });
        runtime.updateSameModelNotice(ctx);
      }

      if (savedTo) {
        ctx.ui.notify(`Saved Advisor models to ${savedTo}`, "info");
      }
    },
  });
};
