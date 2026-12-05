import {
  setAdvisorAgentsMdContextRef,
  setAdvisorAutoLoopGateRef,
  setAdvisorBlockOnBlockedRef,
  setAdvisorCollapseResponsesRef,
  setAdvisorCompletionGateRef,
  setAdvisorCustomInvocationRef,
  setAdvisorDisableSameModelRef,
  setAdvisorEffortRef,
  setAdvisorFailureGateRef,
  setAdvisorFailureModeRef,
  setAdvisorFallbackModelRef,
  setAdvisorGitContextMaxCharsRef,
  setAdvisorGitContextRef,
  setAdvisorHerdrIntegrationRef,
  setAdvisorJevBaseUrlRef,
  setAdvisorJevClassifierRef,
  setAdvisorJevDigestMaxCharsRef,
  setAdvisorJevFilterEnabledRef,
  setAdvisorJevFilterNoulMarginRef,
  setAdvisorJevFilterOverrideWindowRef,
  setAdvisorJevFilterSkipConfidenceRef,
  setAdvisorJevKeyProviderRef,
  setAdvisorJevModelRef,
  setAdvisorJevPricePerMtokRef,
  setAdvisorJevTimeoutMsRef,
  setAdvisorJevTransportRef,
  setAdvisorJevTurnGateEveryTurnsRef,
  setAdvisorJevTurnGateNoulThresholdRef,
  setAdvisorLoopThresholdRef,
  setAdvisorMaxCallsPerSessionRef,
  setAdvisorModelWhitelistRef,
  setAdvisorOutcomeLoggingRef,
  setAdvisorPlanGateRef,
  setAdvisorRedactSecretsRef,
  setAdvisorRef,
  setAdvisorScoutEnabledRef,
  setAdvisorScoutTimeoutMsRef,
  setAdvisorSessionSummaryRef,
  setAdvisorToolPoliciesRef,
  setAdvisorToolResultMaxBytesRef,
  setAdvisorToolResultMaxLinesRef,
  setAdvisorToolsEnabledRef,
  setAdvisorTrackedFileContentRef,
  setAdvisorUntrackedContentRef,
  setAlwaysOnRef,
  setContextMaxCharsRef,
  setExecutorEffortRef,
  setExecutorRef,
  setShowUsageDetailsRef,
  setShowUsageFooterRef,
  setSimpleModeRef,
} from "../state.ts";
import type { AdvisorConfig } from "../types.ts";

const applyOptionalConfig = <Key extends keyof AdvisorConfig>(
  config: AdvisorConfig,
  key: Key,
  apply: (value: NonNullable<AdvisorConfig[Key]>) => void
) => {
  const value = config[key];

  if (value !== undefined) {
    apply(value);
  }
};

const applyNonEmptyStringConfig = (
  value: string | undefined,
  apply: (value: string) => void
) => {
  if (value) {
    apply(value);
  }
};

export const applyConfig = (config: AdvisorConfig) => {
  applyNonEmptyStringConfig(config.executor, setExecutorRef);
  applyNonEmptyStringConfig(config.advisor, setAdvisorRef);
  applyNonEmptyStringConfig(
    config.advisorFallbackModel,
    setAdvisorFallbackModelRef
  );
  applyNonEmptyStringConfig(config.executorEffort, setExecutorEffortRef);
  applyNonEmptyStringConfig(config.advisorEffort, setAdvisorEffortRef);
  applyOptionalConfig(
    config,
    "advisorAgentsMdContext",
    setAdvisorAgentsMdContextRef
  );
  applyOptionalConfig(config, "contextMaxChars", setContextMaxCharsRef);
  applyOptionalConfig(config, "advisorPlanGate", setAdvisorPlanGateRef);
  applyOptionalConfig(config, "advisorFailureGate", setAdvisorFailureGateRef);
  applyOptionalConfig(
    config,
    "advisorCompletionGate",
    setAdvisorCompletionGateRef
  );
  applyOptionalConfig(
    config,
    "advisorCustomInvocation",
    setAdvisorCustomInvocationRef
  );
  applyOptionalConfig(
    config,
    "advisorDisableSameModel",
    setAdvisorDisableSameModelRef
  );
  applyOptionalConfig(
    config,
    "advisorCollapseResponses",
    setAdvisorCollapseResponsesRef
  );
  applyOptionalConfig(
    config,
    "advisorBlockOnBlocked",
    setAdvisorBlockOnBlockedRef
  );
  applyOptionalConfig(config, "advisorAutoLoopGate", setAdvisorAutoLoopGateRef);
  applyOptionalConfig(
    config,
    "advisorLoopThreshold",
    setAdvisorLoopThresholdRef
  );
  applyOptionalConfig(
    config,
    "advisorMaxCallsPerSession",
    setAdvisorMaxCallsPerSessionRef
  );
  applyOptionalConfig(
    config,
    "advisorModelWhitelist",
    setAdvisorModelWhitelistRef
  );
  applyOptionalConfig(
    config,
    "advisorSessionSummary",
    setAdvisorSessionSummaryRef
  );
  applyOptionalConfig(config, "advisorScoutEnabled", setAdvisorScoutEnabledRef);
  applyOptionalConfig(
    config,
    "advisorScoutTimeoutMs",
    setAdvisorScoutTimeoutMsRef
  );
  applyOptionalConfig(config, "showUsageDetails", setShowUsageDetailsRef);
  applyOptionalConfig(config, "showUsageFooter", setShowUsageFooterRef);
  applyOptionalConfig(config, "simpleMode", setSimpleModeRef);
  applyOptionalConfig(config, "advisorToolsEnabled", setAdvisorToolsEnabledRef);
  applyOptionalConfig(config, "alwaysOn", setAlwaysOnRef);
  applyOptionalConfig(config, "gateFailureMode", setAdvisorFailureModeRef);
  applyOptionalConfig(
    config,
    "advisorHerdrIntegration",
    setAdvisorHerdrIntegrationRef
  );
  applyOptionalConfig(
    config,
    "advisorJevFilterEnabled",
    setAdvisorJevFilterEnabledRef
  );
  applyOptionalConfig(
    config,
    "advisorJevFilterSkipConfidence",
    setAdvisorJevFilterSkipConfidenceRef
  );
  applyOptionalConfig(
    config,
    "advisorJevFilterNoulMargin",
    setAdvisorJevFilterNoulMarginRef
  );
  applyOptionalConfig(
    config,
    "advisorJevFilterOverrideWindow",
    setAdvisorJevFilterOverrideWindowRef
  );
  applyNonEmptyStringConfig(config.advisorJevModel, setAdvisorJevModelRef);
  applyOptionalConfig(
    config,
    "advisorJevClassifier",
    setAdvisorJevClassifierRef
  );
  applyOptionalConfig(config, "advisorJevBaseUrl", setAdvisorJevBaseUrlRef);
  applyOptionalConfig(
    config,
    "advisorJevKeyProvider",
    setAdvisorJevKeyProviderRef
  );
  applyOptionalConfig(config, "advisorJevTimeoutMs", setAdvisorJevTimeoutMsRef);
  applyOptionalConfig(
    config,
    "advisorJevDigestMaxChars",
    setAdvisorJevDigestMaxCharsRef
  );
  applyOptionalConfig(
    config,
    "advisorJevPricePerMtok",
    setAdvisorJevPricePerMtokRef
  );
  applyOptionalConfig(config, "advisorJevTransport", setAdvisorJevTransportRef);
  applyOptionalConfig(
    config,
    "advisorJevTurnGateEveryTurns",
    setAdvisorJevTurnGateEveryTurnsRef
  );
  applyOptionalConfig(
    config,
    "advisorJevTurnGateNoulThreshold",
    setAdvisorJevTurnGateNoulThresholdRef
  );
  applyOptionalConfig(
    config,
    "advisorToolResultMaxLines",
    setAdvisorToolResultMaxLinesRef
  );
  applyOptionalConfig(
    config,
    "advisorToolResultMaxBytes",
    setAdvisorToolResultMaxBytesRef
  );
  applyOptionalConfig(
    config,
    "advisorRedactSecrets",
    setAdvisorRedactSecretsRef
  );
  applyOptionalConfig(config, "advisorGitContext", setAdvisorGitContextRef);
  applyOptionalConfig(
    config,
    "advisorGitContextMaxChars",
    setAdvisorGitContextMaxCharsRef
  );
  applyOptionalConfig(config, "advisorToolPolicies", setAdvisorToolPoliciesRef);
  applyOptionalConfig(
    config,
    "advisorUntrackedContent",
    setAdvisorUntrackedContentRef
  );
  applyOptionalConfig(
    config,
    "advisorTrackedFileContent",
    setAdvisorTrackedFileContentRef
  );
  applyOptionalConfig(
    config,
    "advisorOutcomeLogging",
    setAdvisorOutcomeLoggingRef
  );
};
