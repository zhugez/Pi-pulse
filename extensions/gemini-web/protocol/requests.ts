// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import { type WebModel, type WebThinkingLevel, parseWebThinkingLevel } from './models.js';
import { GeminiWebError, type WebPayload, type WebSession, type WebWireRequest } from './types.js';

export function buildDiscoveryRequest(session: WebSession, requestNumber: number): WebWireRequest {
  if (typeof session.authUser !== 'number' || !Number.isSafeInteger(session.authUser) || session.authUser < 0) {
    throw new GeminiWebError('protocol');
  }
  if (typeof session.at !== 'string' || session.at.length === 0) {
    throw new GeminiWebError('auth');
  }

  const query = new URLSearchParams();
  query.set('_reqid', String(requestNumber));
  if (session.buildLabel) query.set('bl', session.buildLabel);
  if (session.sessionId) query.set('f.sid', session.sessionId);
  query.set('hl', session.language || 'en');
  query.set('rpcids', 'otAQ7b');
  query.set('rt', 'c');
  query.set('source-path', `/u/${session.authUser}/app`);

  const selectorHeader = new Array(17).fill(null);
  selectorHeader[0] = 1;
  selectorHeader[8] = [4, 5, 6, 8];
  selectorHeader[16] = session.generationId;

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    Origin: 'https://gemini.google.com',
    Referer: 'https://gemini.google.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'X-Same-Domain': '1',
    'x-goog-ext-73010989-jspb': '[0]',
    'x-goog-ext-525001261-jspb': JSON.stringify(selectorHeader),
  };

  const form = new URLSearchParams();
  form.set('at', session.at);
  form.set('f.req', '[[["otAQ7b","[]",null,"generic"]]]');

  const url = `https://gemini.google.com/u/${session.authUser}/_/BardChatUi/data/batchexecute?${query.toString()}`;

  return {
    url,
    method: 'POST',
    headers,
    body: form.toString(),
  };
}

export function buildGenerateRequest(
  session: WebSession,
  model: WebModel,
  payload: WebPayload,
  requestId: string,
  requestNumber: number,
  thinking: WebThinkingLevel = 'low',
): WebWireRequest {
  if (typeof session.authUser !== 'number' || !Number.isSafeInteger(session.authUser) || session.authUser < 0) {
    throw new GeminiWebError('protocol');
  }
  if (typeof session.at !== 'string' || session.at.length === 0) {
    throw new GeminiWebError('auth');
  }
  if (
    typeof model?.id !== 'string' ||
    !model.id ||
    typeof model.modelNumber !== 'number' ||
    model.modelNumber <= 0 ||
    typeof model.capacity !== 'number' ||
    model.capacity <= 0 ||
    (model.capacityField !== 12 && model.capacityField !== 13)
  ) {
    throw new GeminiWebError('model');
  }
  if (typeof requestId !== 'string' || !requestId) {
    throw new GeminiWebError('protocol');
  }
  if (typeof payload?.prompt !== 'string') {
    throw new GeminiWebError('protocol');
  }

  const query = new URLSearchParams();
  query.set('_reqid', String(requestNumber));
  query.set('at', session.at);
  if (session.buildLabel) query.set('bl', session.buildLabel);
  if (session.sessionId) query.set('f.sid', session.sessionId);
  query.set('hl', session.language || 'en');
  query.set('rt', 'c');

  const thinkingValue = parseWebThinkingLevel(thinking);

  const offset = model.capacityField - 12;
  const selectorHeader = new Array(17 + offset).fill(null);
  selectorHeader[0] = 1;
  selectorHeader[4] = model.id;
  selectorHeader[7] = 0;
  selectorHeader[8] = [4, 5, 6, 8];
  selectorHeader[model.capacityField - 1] = model.capacity;
  selectorHeader[14 + offset] = model.modelNumber;
  selectorHeader[15 + offset] = thinkingValue;
  selectorHeader[16 + offset] = session.generationId;

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
    Origin: 'https://gemini.google.com',
    Referer: 'https://gemini.google.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'X-Same-Domain': '1',
    'x-goog-ext-73010989-jspb': '[0]',
    'x-goog-ext-73010990-jspb': '[0,0,0]',
    'x-goog-ext-525005358-jspb': JSON.stringify([requestId, 1]),
    'x-goog-ext-525001261-jspb': JSON.stringify(selectorHeader),
  };

  const defaultMetadata = ['', '', '', null, null, null, null, null, null, ''];
  const inner = new Array(81).fill(null);
  inner[0] = [payload.prompt];
  inner[1] = [session.language || 'en'];
  inner[2] = defaultMetadata;
  inner[6] = [1];
  inner[7] = 1;
  inner[10] = 1;
  inner[11] = 0;
  inner[17] = [[0]];
  inner[18] = 0;
  inner[27] = 1;
  inner[30] = [4];
  inner[41] = [1];
  inner[45] = 1; // temporary chat flag
  inner[53] = 0;
  inner[59] = requestId;
  inner[61] = [];
  inner[68] = 1;
  inner[79] = model.modelNumber;
  inner[80] = thinkingValue;

  const outer = [null, JSON.stringify(inner)];
  const form = new URLSearchParams();
  form.set('at', session.at);
  form.set('f.req', JSON.stringify(outer));

  const url = `https://gemini.google.com/u/${session.authUser}/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?${query.toString()}`;

  return {
    url,
    method: 'POST',
    headers,
    body: form.toString(),
  };
}
