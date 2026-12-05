import { isString } from "../../content-utils.ts";
import type { JsonValue } from "../../content-utils.ts";
import type { ConfigKeySchema } from "../schema.ts";
import {
  advisorJevBaseUrlRef,
  advisorJevClassifierRef,
  advisorJevDigestMaxCharsRef,
  advisorJevFilterEnabledRef,
  advisorJevFilterNoulMarginRef,
  advisorJevFilterOverrideWindowRef,
  advisorJevFilterSkipConfidenceRef,
  advisorJevKeyProviderRef,
  advisorJevModelRef,
  advisorJevPricePerMtokRef,
  advisorJevTimeoutMsRef,
  advisorJevTransportRef,
  advisorJevTurnGateEveryTurnsRef,
  advisorJevTurnGateNoulThresholdRef,
} from "../state.ts";
import type { AdvisorConfig } from "../types.ts";
import { JEV_TRANSPORTS } from "../types.ts";
import {
  isValidJevBaseUrl,
  isValidJevDigestMaxChars,
  isValidJevKeyProvider,
  isValidJevNoulMargin,
  isValidJevPricePerMtok,
  isValidJevSkipConfidence,
  isValidJevTimeoutMs,
  isValidJevTransport,
  nonNegativeSafeInteger,
} from "./validators.ts";

/** CONFIG_SCHEMA entries for the Jev filter, classifier, and transport keys. */
export const JEV_CONFIG_SCHEMA = {
  advisorJevBaseUrl: {
    accepted:
      "a System One–compatible Base URL over https, or over http on a loopback host",
    current: () => advisorJevBaseUrlRef,
    persisted: true,
    type: "string",
    validate: isValidJevBaseUrl,
  },
  advisorJevClassifier: {
    accepted: "a concrete provider/model classifier reference or jev-api-key",
    current: () => advisorJevClassifierRef,
    persisted: true,
    type: "string",
    validate: (value: unknown): value is JsonValue =>
      isString(value) &&
      (value === "jev-api-key" || /^[^/]+\/.+$/u.test(value.trim())),
  },
  advisorJevDigestMaxChars: {
    accepted: "a non-negative safe integer",
    current: () => advisorJevDigestMaxCharsRef,
    persisted: true,
    type: "number",
    validate: isValidJevDigestMaxChars,
  },
  advisorJevFilterEnabled: {
    accepted: "true or false",
    current: () => advisorJevFilterEnabledRef,
    persisted: true,
    type: "boolean",
  },
  advisorJevFilterNoulMargin: {
    accepted: "a number from 0 through 0.5",
    current: () => advisorJevFilterNoulMarginRef,
    persisted: true,
    type: "number",
    validate: isValidJevNoulMargin,
  },
  advisorJevFilterOverrideWindow: {
    accepted: "a non-negative safe integer",
    current: () => advisorJevFilterOverrideWindowRef,
    persisted: true,
    type: "number",
    validate: nonNegativeSafeInteger,
  },
  advisorJevFilterSkipConfidence: {
    accepted: "a number between 0.5 and 1 inclusive",
    current: () => advisorJevFilterSkipConfidenceRef,
    persisted: true,
    type: "number",
    validate: isValidJevSkipConfidence,
  },
  advisorJevKeyProvider: {
    accepted: "a Pi provider id whose stored login supplies the endpoint key",
    current: () => advisorJevKeyProviderRef,
    persisted: true,
    type: "string",
    validate: isValidJevKeyProvider,
  },
  advisorJevModel: {
    accepted: "a non-empty string",
    current: () => advisorJevModelRef,
    persisted: true,
    type: "string",
  },
  advisorJevPricePerMtok: {
    accepted: "a positive number",
    current: () => advisorJevPricePerMtokRef,
    persisted: true,
    type: "number",
    validate: isValidJevPricePerMtok,
  },
  advisorJevTimeoutMs: {
    accepted: "a positive safe integer",
    current: () => advisorJevTimeoutMsRef,
    persisted: true,
    type: "number",
    validate: isValidJevTimeoutMs,
  },
  advisorJevTransport: {
    accepted: JEV_TRANSPORTS.join(", "),
    current: () => advisorJevTransportRef,
    persisted: true,
    type: "enum",
    validate: isValidJevTransport,
  },
  advisorJevTurnGateEveryTurns: {
    accepted: "a non-negative safe integer (0 disables the turn gate)",
    current: () => advisorJevTurnGateEveryTurnsRef,
    persisted: true,
    type: "number",
    validate: nonNegativeSafeInteger,
  },
  advisorJevTurnGateNoulThreshold: {
    accepted: "a number between 0.5 and 1 inclusive",
    current: () => advisorJevTurnGateNoulThresholdRef,
    persisted: true,
    type: "number",
    validate: isValidJevSkipConfidence,
  },
} as const satisfies Partial<Record<keyof AdvisorConfig, ConfigKeySchema>>;
