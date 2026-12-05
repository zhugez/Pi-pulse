import type { ClassifierResult, Usage } from "@earendil-works/pi-ai";

import { isRecordOf, isString } from "../../content-utils.ts";
import { JevFailure } from "../failure.ts";
import type { JevAnswers, JevClassifierUsage } from "./types.ts";

const isProbability = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1;

export const normalizedUsage = (
  usage: Usage | undefined
): JevClassifierUsage | undefined => {
  if (!usage) {
    return undefined;
  }

  const inputTokens = usage.input;
  const outputTokens = usage.output;
  const inputCost = usage.cost?.input;
  const cacheReadCost = usage.cost?.cacheRead;
  const cacheWriteCost = usage.cost?.cacheWrite;

  if (
    !Number.isFinite(inputTokens) ||
    inputTokens < 0 ||
    !Number.isFinite(outputTokens) ||
    outputTokens < 0
  ) {
    return undefined;
  }

  const completeCost =
    Number.isFinite(inputCost) &&
    inputCost >= 0 &&
    Number.isFinite(cacheReadCost) &&
    cacheReadCost >= 0 &&
    Number.isFinite(cacheWriteCost) &&
    cacheWriteCost >= 0;

  const cost = completeCost
    ? inputCost + cacheReadCost + cacheWriteCost
    : undefined;

  const piUsage =
    completeCost && cost !== undefined
      ? {
          ...usage,
          cost: {
            ...usage.cost,
            input: inputCost,
            output: 0,
            total: cost,
          },
        }
      : undefined;

  return { cost, inputTokens, outputTokens, piUsage };
};

export const normalizeClassifierAnswers = (
  result: Pick<ClassifierResult, "answers">,
  required: readonly (keyof JevAnswers)[]
): JevAnswers => {
  if (!isRecordOf(result.answers)) {
    throw new JevFailure("malformed", "Classifier returned malformed answers.");
  }

  const answers: JevAnswers = {};

  for (const name of required) {
    const answer = result.answers[name];

    if (
      isRecordOf(answer) &&
      answer.type === "bool" &&
      isProbability(answer.probability)
    ) {
      if (name === "self_answerable" || name === "should_consult") {
        answers[name] = { noul: answer.probability, type: "noul" };
      } else {
        throw new JevFailure(
          "malformed",
          `Classifier returned an unexpected bool answer for ${name}.`
        );
      }

      continue;
    }

    if (isRecordOf(answer) && answer.type === "choice") {
      if (!isRecordOf(answer.probabilities) || !isString(answer.choice)) {
        throw new JevFailure(
          "malformed",
          `Classifier returned malformed ${name} choice.`
        );
      }

      const probabilities: Record<string, number> = {};

      for (const [label, probability] of Object.entries(answer.probabilities)) {
        if (!isProbability(probability)) {
          throw new JevFailure(
            "malformed",
            `Classifier returned an invalid ${name} probability.`
          );
        }

        probabilities[label] = probability;
      }

      if (name === "stakes") {
        const expected = ["high", "moderate", "negligible"];

        const distributionTotal = expected.reduce(
          (sum, label) => sum + (probabilities[label] ?? 0),
          0
        );

        if (
          !expected.includes(answer.choice) ||
          expected.some((label) => !Object.hasOwn(probabilities, label)) ||
          distributionTotal <= 0 ||
          Math.abs(distributionTotal - 1) > 0.05
        ) {
          throw new JevFailure(
            "malformed",
            "Classifier returned an incomplete stakes distribution."
          );
        }

        if (!isProbability(answer.confidence)) {
          throw new JevFailure(
            "malformed",
            "Classifier returned invalid stakes confidence."
          );
        }

        answers.stakes = {
          choice: answer.choice,
          confidence: answer.confidence,
          probabilities,
          type: "choice",
        };
      } else {
        throw new JevFailure(
          "malformed",
          `Classifier returned unsupported choice answer for ${name}.`
        );
      }

      continue;
    }

    throw new JevFailure(
      "malformed",
      `Classifier omitted or invalidated ${name}.`
    );
  }

  return answers;
};
