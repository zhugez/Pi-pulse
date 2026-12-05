import type { ConfigKeySchema } from "../schema.ts";
import {
  advisorLoopThresholdRef,
  advisorMaxCallsPerSessionRef,
  advisorModelWhitelistRef,
  advisorOutcomeLoggingRef,
  advisorPlanGateRef,
  advisorRedactSecretsRef,
  advisorScoutEnabledRef,
  advisorScoutTimeoutMsRef,
  advisorSessionSummaryRef,
  advisorToolPoliciesRef,
  advisorToolResultMaxBytesRef,
  advisorToolResultMaxLinesRef,
  advisorToolsEnabledRef,
  advisorTrackedFileContentRef,
  advisorUntrackedContentRef,
} from "../state.ts";
import type { AdvisorConfig } from "../types.ts";
import { MAX_SCOUT_TIMEOUT_MS } from "../types.ts";
import {
  isValidAdvisorModelWhitelist,
  isValidAdvisorToolPolicies,
  isValidLoopThreshold,
  isValidMaxCallsPerSession,
  isValidScoutTimeoutMs,
  isValidToolResultMaxBytes,
  isValidToolResultMaxLines,
} from "./validators.ts";

/** CONFIG_SCHEMA entries for the gate budget, Scout, tool-policy, and
 * disclosure keys (advisorLoopThreshold through advisorUntrackedContent). */
export const POLICY_CONFIG_SCHEMA = {
  advisorLoopThreshold: {
    accepted: "a safe integer of at least 2",
    current: () => advisorLoopThresholdRef,
    persisted: true,
    type: "number",
    validate: isValidLoopThreshold,
  },
  advisorMaxCallsPerSession: {
    accepted: "a non-negative safe integer",
    current: () => advisorMaxCallsPerSessionRef,
    persisted: true,
    type: "number",
    validate: isValidMaxCallsPerSession,
  },
  advisorModelWhitelist: {
    accepted: "an array of non-empty provider/model strings",
    current: () => [...advisorModelWhitelistRef],
    persisted: true,
    type: "array",
    validate: isValidAdvisorModelWhitelist,
  },
  advisorOutcomeLogging: {
    accepted: "true or false",
    current: () => advisorOutcomeLoggingRef,
    persisted: false,
    type: "boolean",
  },
  advisorPlanGate: {
    accepted: "true or false",
    current: () => advisorPlanGateRef,
    persisted: true,
    type: "boolean",
  },
  advisorRedactSecrets: {
    accepted: "true or false",
    current: () => advisorRedactSecretsRef,
    persisted: true,
    type: "boolean",
  },
  advisorScoutEnabled: {
    accepted: "true or false",
    current: () => advisorScoutEnabledRef,
    persisted: true,
    type: "boolean",
  },
  advisorScoutTimeoutMs: {
    accepted: `a positive safe integer no greater than ${MAX_SCOUT_TIMEOUT_MS} milliseconds`,
    current: () => advisorScoutTimeoutMsRef,
    persisted: true,
    type: "number",
    validate: isValidScoutTimeoutMs,
  },
  advisorSessionSummary: {
    accepted: "true or false",
    current: () => advisorSessionSummaryRef,
    persisted: true,
    type: "boolean",
  },
  advisorToolPolicies: {
    accepted:
      "a JSON object with non-empty tool names and full, summary, or exclude values",
    current: () => ({ ...advisorToolPoliciesRef }),
    persisted: true,
    type: "object",
    validate: isValidAdvisorToolPolicies,
  },
  advisorToolResultMaxBytes: {
    accepted: "a non-negative safe integer",
    current: () => advisorToolResultMaxBytesRef,
    persisted: true,
    type: "number",
    validate: isValidToolResultMaxBytes,
  },
  advisorToolResultMaxLines: {
    accepted: "a non-negative safe integer",
    current: () => advisorToolResultMaxLinesRef,
    persisted: true,
    type: "number",
    validate: isValidToolResultMaxLines,
  },
  advisorToolsEnabled: {
    accepted: "true or false",
    current: () => advisorToolsEnabledRef,
    persisted: true,
    type: "boolean",
  },
  advisorTrackedFileContent: {
    accepted: "true or false",
    current: () => advisorTrackedFileContentRef,
    persisted: true,
    type: "boolean",
  },
  advisorUntrackedContent: {
    accepted: "true or false",
    current: () => advisorUntrackedContentRef,
    persisted: true,
    type: "boolean",
  },
} as const satisfies Partial<Record<keyof AdvisorConfig, ConfigKeySchema>>;
