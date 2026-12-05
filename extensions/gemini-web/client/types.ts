// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import type { WebGeneration, WebModel, WebPayload, WebThinkingLevel } from '../protocol.js';

export type WebResponseInfo = Readonly<{
  status: number;
  headers: Record<string, string>;
}>;

export type WebRequestOptions = {
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  thinkingLevel?: WebThinkingLevel;
  onPayload?: (payload: WebPayload) => unknown | Promise<unknown>;
  onResponse?: (response: WebResponseInfo) => void | Promise<void>;
  onFrame?: (frame: unknown) => void | Promise<void>;
};

export type WebClientDependencies = {
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  randomUUID?: () => string;
};

export interface GeminiWebClient {
  refresh(options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>): Promise<readonly WebModel[]>;
  generate(modelId: string, payload: WebPayload, options?: WebRequestOptions): Promise<WebGeneration>;
  close(): void;
}
