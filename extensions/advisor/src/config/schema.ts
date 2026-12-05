import type { JsonValue } from "../content-utils.ts";
import { GIT_CONTEXT_LEVELS, isValidGitContextLevel } from "../git.ts";
import { JEV_CONFIG_SCHEMA } from "./schema/jev-entries.ts";
import { POLICY_CONFIG_SCHEMA } from "./schema/policy-entries.ts";
import {
  configuredModelRef,
  isValidContextMaxChars,
  isValidGateFailureMode,
  nonNegativeSafeInteger,
} from "./schema/validators.ts";
import {
  advisorAgentsMdContextRef,
  advisorAutoLoopGateRef,
  advisorBlockOnBlockedRef,
  advisorCollapseResponsesRef,
  advisorCompletionGateRef,
  advisorCustomInvocationRef,
  advisorDisableSameModelRef,
  advisorEffortRef,
  advisorFailureGateRef,
  advisorFailureModeRef,
  advisorFallbackModelRef,
  advisorGitContextMaxCharsRef,
  advisorGitContextRef,
  advisorHerdrIntegrationRef,
  advisorRef,
  alwaysOnRef,
  contextMaxCharsRef,
  executorEffortRef,
  executorRef,
  showUsageDetailsRef,
  showUsageFooterRef,
  simpleModeRef,
} from "./state.ts";
import type { AdvisorConfig, AdvisorConfigValue } from "./types.ts";
import { GATE_FAILURE_MODES, MAX_CONTEXT_MAX_CHARS } from "./types.ts";

export {
  isValidAdvisorModelWhitelist,
  isValidAdvisorToolPolicies,
  isValidContextMaxChars,
  isValidGateFailureMode,
  isValidLoopThreshold,
  isValidMaxCallsPerSession,
  isValidToolResultMaxBytes,
  isValidToolResultMaxLines,
} from "./schema/validators.ts";

/** One declarative entry per AdvisorConfig key: JSON type, persistence, and
 * the live runtime value behind it. Validation and storage derive from this
 * table; adding a setting means adding exactly one entry here. */
export interface ConfigKeySchema {
  /** Human-readable accepted-value phrase for error messages. */
  accepted: string;
  /** Live runtime value captured by saveConfig. */
  current: () => AdvisorConfigValue;
  /** Included in the state captured and diffed by saveConfig. */
  persisted: boolean;
  /** JSON value type used for the base type check. */
  type: "string" | "boolean" | "number" | "enum" | "object" | "array";
  /** Type beyond the JSON type; honoured for every schema type, not only enum and object. */
  validate?: (value: unknown) => value is JsonValue;
}

export const CONFIG_SCHEMA = {
  advisor: {
    accepted: "a provider/model string",
    current: () => configuredModelRef(advisorRef),
    persisted: true,
    type: "string",
  },
  advisorAgentsMdContext: {
    accepted: "true or false",
    current: () => advisorAgentsMdContextRef,
    persisted: true,
    type: "boolean",
  },
  advisorAutoLoopGate: {
    accepted: "true or false",
    current: () => advisorAutoLoopGateRef,
    persisted: true,
    type: "boolean",
  },
  advisorBlockOnBlocked: {
    accepted: "true or false",
    current: () => advisorBlockOnBlockedRef,
    persisted: true,
    type: "boolean",
  },
  advisorCollapseResponses: {
    accepted: "true or false",
    current: () => advisorCollapseResponsesRef,
    persisted: true,
    type: "boolean",
  },
  advisorCompletionGate: {
    accepted: "true or false",
    current: () => advisorCompletionGateRef,
    persisted: true,
    type: "boolean",
  },
  advisorCustomInvocation: {
    accepted: "a string",
    current: () => advisorCustomInvocationRef,
    persisted: true,
    type: "string",
  },
  advisorDisableSameModel: {
    accepted: "true or false",
    current: () => advisorDisableSameModelRef,
    persisted: true,
    type: "boolean",
  },
  advisorEffort: {
    accepted: "a string",
    current: () => advisorEffortRef,
    persisted: true,
    type: "string",
  },
  advisorFailureGate: {
    accepted: "true or false",
    current: () => advisorFailureGateRef,
    persisted: true,
    type: "boolean",
  },
  advisorFallbackModel: {
    accepted: "a provider/model string",
    current: () => configuredModelRef(advisorFallbackModelRef),
    persisted: true,
    type: "string",
  },
  advisorGitContext: {
    accepted: GIT_CONTEXT_LEVELS.join(", "),
    current: () => advisorGitContextRef,
    persisted: true,
    type: "enum",
    validate: isValidGitContextLevel,
  },
  advisorGitContextMaxChars: {
    accepted: "a non-negative safe integer",
    current: () => advisorGitContextMaxCharsRef,
    persisted: true,
    type: "number",
    validate: nonNegativeSafeInteger,
  },
  advisorHerdrIntegration: {
    accepted: "true or false",
    current: () => advisorHerdrIntegrationRef,
    persisted: true,
    type: "boolean",
  },
  ...JEV_CONFIG_SCHEMA,
  ...POLICY_CONFIG_SCHEMA,
  alwaysOn: {
    accepted: "true or false",
    current: () => alwaysOnRef,
    persisted: true,
    type: "boolean",
  },
  contextMaxChars: {
    accepted: `a safe integer from 0 through ${MAX_CONTEXT_MAX_CHARS}`,
    current: () => contextMaxCharsRef,
    persisted: true,
    type: "number",
    validate: isValidContextMaxChars,
  },
  executor: {
    accepted: "a provider/model string",
    current: () => configuredModelRef(executorRef),
    persisted: true,
    type: "string",
  },
  executorEffort: {
    accepted: "a string",
    current: () => executorEffortRef,
    persisted: true,
    type: "string",
  },
  gateFailureMode: {
    accepted: GATE_FAILURE_MODES.join(", "),
    current: () => advisorFailureModeRef,
    persisted: true,
    type: "enum",
    validate: isValidGateFailureMode,
  },
  showUsageDetails: {
    accepted: "true or false",
    current: () => showUsageDetailsRef,
    persisted: true,
    type: "boolean",
  },
  showUsageFooter: {
    accepted: "true or false",
    current: () => showUsageFooterRef,
    persisted: true,
    type: "boolean",
  },
  simpleMode: {
    accepted: "true or false",
    current: () => simpleModeRef,
    persisted: true,
    type: "boolean",
  },
} as const satisfies Record<keyof AdvisorConfig, ConfigKeySchema>;

export type ConfigKey = keyof typeof CONFIG_SCHEMA;

// SAFETY: CONFIG_SCHEMA satisfies Record<keyof AdvisorConfig, ConfigKeySchema>, so Object.keys yields exactly ConfigKey.
export const configKeys = Object.keys(CONFIG_SCHEMA) as ConfigKey[];

/** Keys saveConfig captures, diffs, and writes to advisor.json. */
export type PersistedConfigKey = {
  [Key in ConfigKey]: (typeof CONFIG_SCHEMA)[Key]["persisted"] extends true
    ? Key
    : never;
}[ConfigKey];

export const SAVED_CONFIG_KEYS: readonly PersistedConfigKey[] =
  configKeys.filter(
    (key): key is PersistedConfigKey => CONFIG_SCHEMA[key].persisted
  );

/** Widened per-key view for consumers that index by dynamic key. */
const SCHEMA_BY_KEY: Record<ConfigKey, ConfigKeySchema> = CONFIG_SCHEMA;

export { configuredModelRef, SCHEMA_BY_KEY };
