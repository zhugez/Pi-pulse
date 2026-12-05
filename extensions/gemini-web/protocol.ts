// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

export {
  GEMINI_WEB_API,
  PROVIDER_ID,
  deriveBaseModelSlug,
  getFriendlyModelId,
  getFriendlyModelName,
  parseWebThinkingLevel,
  validateWebThinkingLevel,
} from './protocol/models.js';
export type { WebModel, WebThinkingLevel } from './protocol/models.js';
export { GeminiWebError, safeWebError } from './protocol/types.js';
export type {
  DecodedReply,
  PreparedPrompt,
  WebBootstrap,
  WebErrorCode,
  WebGeneration,
  WebPayload,
  WebSession,
  WebWireRequest,
} from './protocol/types.js';
export { parseBootstrap } from './protocol/bootstrap.js';
export { decodeWebFrames } from './protocol/frames.js';
export { parseModelCatalog } from './protocol/catalog.js';
export { buildDiscoveryRequest, buildGenerateRequest } from './protocol/requests.js';
export { extractThinkingAndText, parseGeneration } from './protocol/generation.js';
export { preparePrompt } from './protocol/prompt.js';
export { decodeReply } from './protocol/reply.js';
