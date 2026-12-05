// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import { GeminiWebError, type WebBootstrap } from './types.js';

const accessTokenRegex = /"(?:SNlM0e|thykhd)":"([^"\\]*(?:\\.[^"\\]*)*)"/;
const accessTokenFallbackRegex = /\["(?:SNlM0e|thykhd)","([^"\\]*(?:\\.[^"\\]*)*)"\]/;
const escapedAccessTokenRegex = /\\"(?:SNlM0e|thykhd)\\":\\"([^"\\]*(?:\\.[^"\\]*)*)\\"/;
const escapedAccessTokenFallbackRegex = /\[\\"(?:SNlM0e|thykhd)\\",\\"([^"\\]*(?:\\.[^"\\]*)*)\\"\]/;

const buildLabelRegex = /"cfb2h":"([^"\\]*(?:\\.[^"\\]*)*)"/;
const escapedBuildLabelRegex = /\\"cfb2h\\":\\"([^"\\]*(?:\\.[^"\\]*)*)\\"/;

const sessionIDRegex = /"FdrFJe":"([^"\\]*(?:\\.[^"\\]*)*)"/;
const escapedSessionIDRegex = /\\"FdrFJe\\":\\"([^"\\]*(?:\\.[^"\\]*)*)\\"/;

const languageRegex = /"TuX5cc":"([^"\\]*(?:\\.[^"\\]*)*)"/;
const escapedLanguageRegex = /\\"TuX5cc\\":\\"([^"\\]*(?:\\.[^"\\]*)*)\\"/;

function unescapeJsonString(str: string): string {
  try {
    return JSON.parse(`"${str}"`);
  } catch {
    return str
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t');
  }
}

export function parseBootstrap(html: string): WebBootstrap {
  let atMatch = accessTokenRegex.exec(html);
  if (!atMatch) atMatch = accessTokenFallbackRegex.exec(html);
  if (!atMatch) atMatch = escapedAccessTokenRegex.exec(html);
  if (!atMatch) atMatch = escapedAccessTokenFallbackRegex.exec(html);

  if (!atMatch || !atMatch[1]) {
    throw new GeminiWebError('auth');
  }

  const at = unescapeJsonString(atMatch[1]).trim();
  if (!at) {
    throw new GeminiWebError('auth');
  }

  let buildLabelMatch = buildLabelRegex.exec(html);
  if (!buildLabelMatch) buildLabelMatch = escapedBuildLabelRegex.exec(html);
  const buildLabel = buildLabelMatch && buildLabelMatch[1] ? unescapeJsonString(buildLabelMatch[1]).trim() : '';

  let sessionIDMatch = sessionIDRegex.exec(html);
  if (!sessionIDMatch) sessionIDMatch = escapedSessionIDRegex.exec(html);
  const sessionId = sessionIDMatch && sessionIDMatch[1] ? unescapeJsonString(sessionIDMatch[1]).trim() : '';

  let languageMatch = languageRegex.exec(html);
  if (!languageMatch) languageMatch = escapedLanguageRegex.exec(html);
  const language = languageMatch && languageMatch[1] ? unescapeJsonString(languageMatch[1]).trim() : 'en';

  return {
    at,
    buildLabel,
    sessionId,
    language: language || 'en',
  };
}
