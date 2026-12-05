import type {
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierResult,
  ModelsClassifierOptions,
  Usage,
} from "@earendil-works/pi-ai";

export type JevQuestionSet = ClassifierContext["questions"];

export interface JevBooleanPolicyAnswer {
  noul: number;
  type: "noul";
}

export interface JevChoicePolicyAnswer {
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
  type: "choice";
}

export type JevPolicyAnswer = JevBooleanPolicyAnswer | JevChoicePolicyAnswer;

export interface JevAnswers {
  self_answerable?: JevPolicyAnswer;
  should_consult?: JevPolicyAnswer;
  stakes?: JevPolicyAnswer;
}

export interface JevClassifierUsage {
  cost?: number;
  inputTokens: number;
  outputTokens: number;
  piUsage?: Usage;
}

export interface JevClassifierResult {
  answers: JevAnswers;
  model: string;
  usage?: JevClassifierUsage;
}

export interface JevClassifierOptions {
  apiKey?: string;
  signal?: AbortSignal;
}

export interface JevClassifierRegistry {
  classify: (
    model: ClassifierModel<ClassifierApi>,
    context: ClassifierContext,
    options?: ModelsClassifierOptions
  ) => Promise<ClassifierResult>;
  findOfType: (
    type: "classifier",
    provider: string,
    modelId: string
  ) => ClassifierModel<ClassifierApi> | undefined;
}

export interface JevClassifierContext {
  modelRegistry: JevClassifierRegistry;
  signal?: AbortSignal;
}
