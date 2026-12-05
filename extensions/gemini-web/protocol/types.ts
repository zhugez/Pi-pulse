// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import type { Tool, ToolCall } from '@earendil-works/pi-ai';

export type WebBootstrap = Readonly<{
  at: string;
  buildLabel: string;
  sessionId: string;
  language: string;
}>;

export type WebSession = WebBootstrap &
  Readonly<{
    authUser: number;
    generationId: string;
  }>;

export type WebWireRequest = Readonly<{
  url: string;
  method: 'POST';
  headers: Readonly<Record<string, string>>;
  body: string;
}>;

export type WebPayload = Readonly<{ prompt: string }>;

export type PreparedPrompt = Readonly<{
  payload: WebPayload;
  tools: Tool[];
}>;

export type WebGeneration = Readonly<{ text: string; thinking?: string }>;

export type DecodedReply = Readonly<{
  text: string;
  toolCalls: ToolCall[];
}>;

export type WebErrorCode =
  | 'credentials'
  | 'auth'
  | 'network'
  | 'http'
  | 'protocol'
  | 'model'
  | 'tools'
  | 'unsupported'
  | 'storage'
  | 'closed';

function defaultErrorMessage(code: WebErrorCode, status?: number): string {
  switch (code) {
    case 'credentials':
      return 'Gemini Web credentials are missing or invalid.';
    case 'auth':
      return 'Gemini Web authentication failed. Check credentials or session.';
    case 'network':
      return 'Gemini Web network request failed.';
    case 'http':
      return typeof status === 'number'
        ? `Gemini Web request failed with HTTP status ${status}.`
        : 'Gemini Web HTTP request failed.';
    case 'protocol':
      return 'Gemini Web protocol error: unexpected response format.';
    case 'model':
      return 'Gemini Web model is unavailable or invalid.';
    case 'tools':
      return 'Gemini Web tool call error: invalid tool call format or schema validation failed.';
    case 'unsupported':
      return 'Gemini Web unsupported feature or content type.';
    case 'storage':
      return 'Gemini Web credential storage error.';
    case 'closed':
      return 'Gemini Web client is closed.';
  }
}

export class GeminiWebError extends Error {
  readonly code: WebErrorCode;
  readonly status?: number;

  constructor(code: WebErrorCode, status?: number) {
    super(defaultErrorMessage(code, status));
    this.name = 'GeminiWebError';
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function safeWebError(error: unknown): string {
  if (error instanceof GeminiWebError) {
    return error.message;
  }
  if (
    error instanceof Error &&
    (error.name === 'AbortError' ||
      error.message.toLowerCase().includes('aborted') ||
      error.message.toLowerCase().includes('abort'))
  ) {
    return 'Operation was aborted.';
  }
  return 'Gemini Web operation failed.';
}
