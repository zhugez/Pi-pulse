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
	type WebRequestOptions,
	type WebResponseInfo,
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

test('GeminiWebClient.generate: executes generation with exact routing headers, onPayload prompt replacement, onResponse safe headers, and onFrame', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-2.0-flash',
      name: 'Gemini 2.0 Flash',
      capacity: 2,
      capacityField: 12,
      modelNumber: 1,
    };

    const cred = createTestCredential({
      revision: 'rev-gen-1',
      cookieHeader: '__Secure-1PSID=psid_v; __Secure-1PSIDTS=psidts_v',
      models: [model],
    });
    await store.save(cred);

    let capturedPostUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = '';

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml('token_gen_at', 'bl_gen', 'sid_gen'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }

      if (url.includes('/StreamGenerate')) {
        capturedPostUrl = url;
        capturedBody = String(init?.body);
        new Headers(init?.headers as any).forEach((val, key) => {
          capturedHeaders[key] = val;
        });

        const genPayload = makeSyntheticGenerationPayload('Hello generated response!');
        return new Response(genPayload, {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'retry-after': '60',
            'set-cookie': 'secret_cookie=leak; Path=/', // Must not leak to onResponse
            'location': 'https://secret.com', // Must not leak to onResponse
          },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = createGeminiWebClient(store, {
      fetch: mockFetch,
      now: () => 1000000,
      randomUUID: () => 'uuid-gen-1',
    });

    let exposedResponse: WebResponseInfo | undefined;
    const receivedFrames: unknown[] = [];

    const options: WebRequestOptions = {
      onPayload: (payload) => {
        assert.equal(payload.prompt, 'Original prompt');
        return { prompt: 'Replaced prompt by hook' };
      },
      onResponse: (response) => {
        exposedResponse = response;
      },
      onFrame: (frame) => {
        receivedFrames.push(frame);
      },
    };

    const generation = await client.generate(model.id, { prompt: 'Original prompt' }, options);
    assert.equal(generation.text, 'Hello generated response!');

    // Verify wire URL and model header
    assert.match(capturedPostUrl, /https:\/\/gemini\.google\.com\/u\/0\/_\/BardChatUi\/data\/assistant\.lamda\.BardFrontendService\/StreamGenerate/);
    assert.match(capturedHeaders['cookie'], /__Secure-1PSID=psid_v/);

    // Verify 81-slot body received replaced prompt
    const parsedBody = new URLSearchParams(capturedBody);
    assert.equal(parsedBody.get('at'), 'token_gen_at');
    const innerReq = JSON.parse(parsedBody.get('f.req') ?? '[]');
    const innerData = JSON.parse(innerReq[1]);
    assert.equal(innerData.length, 81);
    assert.deepEqual(innerData[0], ['Replaced prompt by hook']);

    // Verify onResponse safe headers (no Set-Cookie, no Location)
    assert.ok(exposedResponse);
    assert.equal(exposedResponse.status, 200);
    assert.equal(exposedResponse.headers['content-type'], 'application/json');
    assert.equal(exposedResponse.headers['retry-after'], '60');
    assert.equal(exposedResponse.headers['set-cookie'], undefined);
    assert.equal(exposedResponse.headers['location'], undefined);

    // Verify onFrame received frames
    assert.ok(receivedFrames.length > 0);

    // Test bootstrap TTL caching: second call does not re-fetch bootstrap HTML
    let bootstrapFetchCount = 0;
    const mockFetch2: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        bootstrapFetchCount++;
        return new Response(makeSyntheticBootstrapHtml('token_gen_at', 'bl_gen', 'sid_gen'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response(makeSyntheticGenerationPayload('Second answer'), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const client2 = createGeminiWebClient(store, {
      fetch: mockFetch2,
      now: () => 1000000,
    });
    await client2.generate(model.id, { prompt: 'Call 1' });
    assert.equal(bootstrapFetchCount, 1);
    await client2.generate(model.id, { prompt: 'Call 2' });
    assert.equal(bootstrapFetchCount, 1); // Still 1! Reused cached bootstrap within 10min TTL.

    // Rejects unknown model
    await assert.rejects(
      client2.generate('unknown-model-id', { prompt: 'Test' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'model',
    );

    client.close();
    client2.close();
  });
});

test('GeminiWebClient: no duplicate generation retries on network/HTTP failure and bootstrap invalidation on 401', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-2.0-flash',
      name: 'Gemini 2.0 Flash',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    const cred = createTestCredential({
      revision: 'rev-retry-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      models: [model],
    });
    await store.save(cred);

    let generateAttempts = 0;
    const mockFailFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml(), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/StreamGenerate')) {
        generateAttempts++;
        return new Response('Rate limited', { status: 429 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = createGeminiWebClient(store, {
      fetch: mockFailFetch,
      now: () => 1000000,
    });

    // Request should fail immediately without retrying generation POST
    await assert.rejects(
      client.generate(model.id, { prompt: 'Test rate limit' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'http' && err.status === 429,
    );
    assert.equal(generateAttempts, 1); // Exactly 1 attempt! No duplicate generation replay.

    // 401 on generation invalidates bootstrap
    let authFailAttempts = 0;
    let bootstrapAttempts = 0;
    const mockAuthFailFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        bootstrapAttempts++;
        return new Response(makeSyntheticBootstrapHtml(), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      if (url.includes('/StreamGenerate')) {
        authFailAttempts++;
        return new Response('Unauthorized', { status: 401 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const clientAuth = createGeminiWebClient(store, {
      fetch: mockAuthFailFetch,
      now: () => 1000000,
    });

    await assert.rejects(
      clientAuth.generate(model.id, { prompt: 'Test auth' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
    );
    assert.equal(authFailAttempts, 1);
    assert.equal(bootstrapAttempts, 1);

    // Second call must re-fetch bootstrap because 401 invalidated it
    await assert.rejects(
      clientAuth.generate(model.id, { prompt: 'Test auth 2' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
    );
    assert.equal(bootstrapAttempts, 2); // Re-fetched bootstrap!

    client.close();
    clientAuth.close();
  });
});
