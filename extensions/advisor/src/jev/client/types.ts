import type { Fetch } from "@typesafe-ai/sdk";

import type { RecordValue } from "../../content-utils.ts";
import type { JevTransportKind } from "../transport.ts";

interface JevUsage {
  cost?: number;
  inputTokens: number;
  outputTokens: number;
}

export interface JevAskResult {
  answers: RecordValue;
  model: string;
  usage: JevUsage;
}

export interface JevClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: Fetch;
  model: string;
  pricePerMtok?: number;
  timeoutMs: number;
  transport: JevTransportKind;
}
