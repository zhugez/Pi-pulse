import type { ClassifierModel } from "@earendil-works/pi-ai";

import { JEV_API_KEY_CLASSIFIER } from "../../config/types.ts";
import { classifyWithJev } from "../../jev/classifier.ts";
import { nativeScreeningQuestions } from "../../jev/questions.ts";
import type { JevClassifierRegistryAccess } from "../types.ts";

export interface Choice {
  action: "classifier" | "use-key" | "replace-key";
  label: string;
  model?: ClassifierModel<string>;
  ref: string;
}

const rates = (model: ClassifierModel<string>) => {
  const modelRates = model.cost;

  return modelRates.input === 0 && modelRates.output === 0
    ? "$0/M tokens"
    : `$${modelRates.input}/$${modelRates.output} per Mtok`;
};

/** One classifier choice per catalog model, labelled with provider and rates. */
export const classifierChoices = (
  models: readonly ClassifierModel<string>[] | undefined,
  modelRegistry: JevClassifierRegistryAccess | undefined
): Choice[] =>
  (models ?? []).map((model: ClassifierModel<string>) => ({
    action: "classifier" as const,
    label: `${modelRegistry?.getProviderDisplayName(model.provider) ?? model.provider} / ${model.id} (${rates(model)})`,
    model,
    ref: `${model.provider}/${model.id}`,
  }));

/** Jev API Key choices, offering reuse only when a key is already stored. */
export const jevKeyChoices = (hasStoredKey: boolean): Choice[] =>
  hasStoredKey
    ? [
        {
          action: "use-key",
          label: "Jev API Key (use stored key)",
          ref: JEV_API_KEY_CLASSIFIER,
        },
        {
          action: "replace-key",
          label: "Replace Jev API Key…",
          ref: JEV_API_KEY_CLASSIFIER,
        },
      ]
    : [
        {
          action: "replace-key",
          label: "Jev API Key… (enter TypeSafe key)",
          ref: JEV_API_KEY_CLASSIFIER,
        },
      ];

/** Runs one native screening classification to prove the classifier works. */
export const verifyClassifier = async (
  modelRegistry: JevClassifierRegistryAccess | undefined,
  model: ClassifierModel<string>,
  apiKey?: string
) => {
  if (!modelRegistry) {
    throw new Error("Pi classifier registry is unavailable.");
  }

  const state = {
    recent_conversation: "Classifier verification check.",
    role: "executor",
  };

  const result = await classifyWithJev(
    { modelRegistry, signal: undefined },
    `${model.provider}/${model.id}`,
    state,
    nativeScreeningQuestions,
    { apiKey }
  );

  if (!result.answers.self_answerable || !result.answers.stakes) {
    throw new Error("Classifier returned an incomplete verification result.");
  }
};
