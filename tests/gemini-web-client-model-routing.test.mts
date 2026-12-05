// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import {
	CookieCredentialStore,
} from '../extensions/gemini-web/auth.ts';
import {
	createGeminiWebClient,
} from '../extensions/gemini-web/client.ts';
import {
	GeminiWebError,
	type WebModel,
} from '../extensions/gemini-web/protocol.ts';
import {
	createTestCredential,
	makeSyntheticBootstrapHtml,
	makeSyntheticGenerationPayload,
	withTempDir,
} from './helpers/gemini-web.ts';

test('GeminiWebClient.generate: friendly ID resolution sends raw routing ID in wire headers, supports legacy raw ID, and rejects unknown ID', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    // Using one of the user-observed models
    const rawRoutingId = '8c46e95b1a07cecc';
    const model: WebModel = {
      id: rawRoutingId,
      name: '3.5 Flash-Lite',
      capacity: 1,
      capacityField: 13,
      modelNumber: 2,
    };

    // Two colliding models sharing the same first 8 hex characters and display name
    const rawCollidingA = '1111222233334444';
    const rawCollidingB = '11112222aaaaaaaa';
    const modelColA: WebModel = {
      id: rawCollidingA,
      name: '3.8 Flash',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    const modelColB: WebModel = {
      id: rawCollidingB,
      name: '3.8 Flash',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };

    const cred = createTestCredential({
      revision: 'rev-naming-1',
      cookieHeader: '__Secure-1PSID=psid_val; __Secure-1PSIDTS=psidts_val',
      models: [model, modelColA, modelColB],
    });
    await store.save(cred);

    let capturedHeaders: Record<string, string> = {};

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml('token_naming', 'bl_naming', 'sid_naming'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/StreamGenerate')) {
        new Headers(init?.headers as any).forEach((val, key) => {
          capturedHeaders[key] = val;
        });
        return new Response(makeSyntheticGenerationPayload('Answer from 3.5 Flash-Lite'), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = createGeminiWebClient(store, {
      fetch: mockFetch,
      now: () => 1000000,
    });

    // 1. Generation by friendly ID 'gemini-3.5-flash-lite'
    const genFriendly = await client.generate('gemini-3.5-flash-lite', { prompt: 'Hi friendly' });
    assert.equal(genFriendly.text, 'Answer from 3.5 Flash-Lite');

    // Verify wire header contains raw routing ID '8c46e95b1a07cecc' in slot 4
    const modelHeaderFriendly = capturedHeaders['x-goog-ext-525001261-jspb'];
    assert.ok(modelHeaderFriendly, 'x-goog-ext-525001261-jspb header must be present');
    const parsedHeaderFriendly = JSON.parse(modelHeaderFriendly);
    // Slot 4 is the routing model ID
    assert.equal(parsedHeaderFriendly[4], rawRoutingId);
    // Offset for capacityField=13 is 13 - 12 = 1; model number at 14+offset = 15
    assert.equal(parsedHeaderFriendly[15], 2);

    // 2. Generation by raw ID '8c46e95b1a07cecc' (legacy backward compatibility)
    capturedHeaders = {};
    const genRaw = await client.generate(rawRoutingId, { prompt: 'Hi raw' });
    assert.equal(genRaw.text, 'Answer from 3.5 Flash-Lite');
    const modelHeaderRaw = capturedHeaders['x-goog-ext-525001261-jspb'];
    assert.ok(modelHeaderRaw);
    const parsedHeaderRaw = JSON.parse(modelHeaderRaw);
    assert.equal(parsedHeaderRaw[4], rawRoutingId);

    // 3. Both colliding models with same first 8 chars resolve to their respective raw wire IDs
    capturedHeaders = {};
    await client.generate('gemini-3.8-flash-1111222233334444', { prompt: 'Hi colA' });
    const parsedHeaderColA = JSON.parse(capturedHeaders['x-goog-ext-525001261-jspb']);
    assert.equal(parsedHeaderColA[4], rawCollidingA);

    capturedHeaders = {};
    await client.generate('gemini-3.8-flash-11112222aaaaaaaa', { prompt: 'Hi colB' });
    const parsedHeaderColB = JSON.parse(capturedHeaders['x-goog-ext-525001261-jspb']);
    assert.equal(parsedHeaderColB[4], rawCollidingB);

    // 4. Unknown model ID fails before generate POST with GeminiWebError('model')
    await assert.rejects(
      client.generate('non-existent-model', { prompt: 'Hi fail' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'model',
    );

    // 5. Thinking levels: medium (4) and high (2), and prompt hook cannot override thinking level
    let lastCapturedBody = '';
    const mockThinkingFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml('token_naming', 'bl_naming', 'sid_naming'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/StreamGenerate')) {
        lastCapturedBody = String(init?.body);
        new Headers(init?.headers as any).forEach((val, key) => {
          capturedHeaders[key] = val;
        });
        return new Response(makeSyntheticGenerationPayload('Answer with thinking'), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const clientThinking = createGeminiWebClient(store, { fetch: mockThinkingFetch });

    // Medium effort -> wire 4
    capturedHeaders = {};
    await clientThinking.generate('gemini-3.5-flash-lite', { prompt: 'Test medium' }, {
      thinkingLevel: 'medium',
      onPayload: (p) => ({ prompt: 'Modified prompt' }),
    });
    const headerMed = JSON.parse(capturedHeaders['x-goog-ext-525001261-jspb']);
    assert.equal(headerMed[16], 4); // 15 + (13 - 12) = 16
    const innerMed = JSON.parse(JSON.parse(new URLSearchParams(lastCapturedBody).get('f.req')!)[1]);
    assert.equal(innerMed[80], 4);
    assert.deepEqual(innerMed[0], ['Modified prompt']); // Prompt hook modified prompt, but wire thinking remains 4

    // High effort -> wire 2
    capturedHeaders = {};
    await clientThinking.generate('gemini-3.5-flash-lite', { prompt: 'Test high' }, { thinkingLevel: 'high' });
    const headerHigh = JSON.parse(capturedHeaders['x-goog-ext-525001261-jspb']);
    assert.equal(headerHigh[16], 2);
    const innerHigh = JSON.parse(JSON.parse(new URLSearchParams(lastCapturedBody).get('f.req')!)[1]);
    assert.equal(innerHigh[80], 2);

    // Unsupported thinking level rejected before network
    await assert.rejects(
      clientThinking.generate('gemini-3.5-flash-lite', { prompt: 'Test invalid' }, { thinkingLevel: 'off' as any }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'unsupported',
    );
    await assert.rejects(
      clientThinking.generate('gemini-3.5-flash-lite', { prompt: 'Test invalid' }, { thinkingLevel: 'xhigh' as any }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'unsupported',
    );
  });
});
