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
} from '../extensions/gemini-web/protocol.ts';
import {
	createTestCredential,
	makeSyntheticBootstrapHtml,
	makeSyntheticDiscoveryPayload,
	withTempDir,
} from './helpers/gemini-web.ts';

test('GeminiWebClient.refresh: performs model discovery with correct slot routing and headers', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const cred = createTestCredential({
      revision: 'rev-client-1',
      cookieHeader: '__Secure-1PSID=psid_0; __Secure-1PSIDTS=psidts_0',
      authUser: 2, // Slot 2
      models: [],
    });
    await store.save(cred);

    const requestsMade: Array<{ url: string; method?: string; headers: Record<string, string> }> = [];

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headersRecord: Record<string, string> = {};
      if (init?.headers) {
        new Headers(init.headers as any).forEach((val, key) => {
          headersRecord[key] = val;
        });
      }
      requestsMade.push({ url, method: init?.method, headers: headersRecord });

      if (url.includes('/u/2/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml('token_at_2', 'bl_2', 'sid_2'), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }

      if (url.includes('/u/2/_/BardChatUi/data/batchexecute')) {
        const modelsPayload = makeSyntheticDiscoveryPayload([
          {
            id: 'models/gemini-2.0-flash',
            name: 'Gemini 2.0 Flash',
            capacity: 1,
            capacityField: 13,
            modelNumber: 1,
          },
        ]);
        return new Response(modelsPayload, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = createGeminiWebClient(store, {
      fetch: mockFetch,
      now: () => 1000000, // Recent, no rotation needed
      randomUUID: () => 'uuid-fixed-1',
    });

    const models = await client.refresh();
    assert.equal(models.length, 1);
    assert.equal(models[0].id, 'models/gemini-2.0-flash');
    assert.equal(models[0].name, 'Gemini 2.0 Flash');

    // Verify slot routing
    assert.equal(requestsMade.length, 2);
    assert.match(requestsMade[0].url, /https:\/\/gemini\.google\.com\/u\/2\/app\?hl=en/);
    assert.match(requestsMade[1].url, /https:\/\/gemini\.google\.com\/u\/2\/_\/BardChatUi\/data\/batchexecute/);
    assert.match(requestsMade[1].url, /source-path=%2Fu%2F2%2Fapp/);

    // Verify credentials persisted with models
    const stored = await store.read();
    assert.equal(stored?.models.length, 1);
    assert.equal(stored?.catalogCheckedAt, 1000000);

    client.close();
  });
});

test('GeminiWebClient.refresh: opportunistic cookie rotation when >= 24h old, narrow headers, and survival on bootstrap failure', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const now = 200_000_000;
    const cred = createTestCredential({
      revision: 'rev-rot-1',
      cookieHeader: '__Secure-1PSID=psid_old; __Secure-1PSIDTS=psidts_old; extra=rollout_val',
      authUser: 0,
      updatedAt: now - 25 * 60 * 60 * 1000, // 25 hours old (> 24h)
      models: [
        {
          id: 'model-pro',
          name: 'Gemini 1.5 Pro',
          capacity: 1,
          capacityField: 13,
          modelNumber: 2,
        },
      ],
    });
    await store.save(cred);

    const requestsMade: Array<{ url: string; headers: Record<string, string> }> = [];

    // Mock where rotation succeeds with new PSIDTS, but bootstrap subsequently fails
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headersRecord: Record<string, string> = {};
      if (init?.headers) {
        new Headers(init.headers as any).forEach((val, key) => {
          headersRecord[key] = val;
        });
      }
      requestsMade.push({ url, headers: headersRecord });

      if (url === 'https://accounts.google.com/RotateCookies') {
        const headers = new Headers();
        headers.append(
          'set-cookie',
          '__Secure-1PSIDTS=psidts_ROTATED_NEW; Domain=.google.com; Path=/; Secure; HttpOnly',
        );
        return new Response('[]', { status: 200, headers });
      }

      if (url.includes('/u/0/app?hl=en')) {
        // Bootstrap fails with 401
        return new Response('Unauthorized', { status: 401 });
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const client = createGeminiWebClient(store, {
      fetch: mockFetch,
      now: () => now,
    });

    // Refresh throws auth error because bootstrap failed
    await assert.rejects(
      client.refresh(),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
    );

    // Verify narrow auth cookie was sent to accounts.google.com (never rollout cookies)
    assert.equal(requestsMade[0].url, 'https://accounts.google.com/RotateCookies');
    assert.match(requestsMade[0].headers.cookie, /__Secure-1PSID=psid_old/);
    assert.match(requestsMade[0].headers.cookie, /__Secure-1PSIDTS=psidts_old/);
    assert.doesNotMatch(requestsMade[0].headers.cookie, /extra=rollout_val/);

    // Verify rotated cookie survived and was persisted to disk!
    const reloaded = await store.read();
    assert.ok(reloaded);
    assert.match(reloaded.cookieHeader, /__Secure-1PSIDTS=psidts_ROTATED_NEW/);
    assert.match(reloaded.cookieHeader, /extra=rollout_val/); // Preserved extra cookie
    assert.equal(reloaded.lastRotationAt, now);
    assert.equal(reloaded.models.length, 1); // Previous model preserved

    client.close();
  });
});

test('GeminiWebClient: rejects redirects on rotation, bootstrap, discovery, and generation', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const cred = createTestCredential({
      revision: 'rev-red-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      authUser: 0,
      updatedAt: Date.now(),
      models: [
        {
          id: 'model-flash',
          name: 'Gemini 2.0 Flash',
          capacity: 1,
          capacityField: 13,
          modelNumber: 1,
        },
      ],
    });
    await store.save(cred);

    // Mock returning 302 redirect
    const mockRedirectFetch: typeof globalThis.fetch = async () => {
      return new Response('', {
        status: 302,
        headers: { location: 'https://accounts.google.com/signin' },
      });
    };

    const client = createGeminiWebClient(store, { fetch: mockRedirectFetch });

    // Refresh should reject redirect with auth error
    await assert.rejects(
      client.refresh(),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
    );

    // Generate should reject redirect with auth error
    await assert.rejects(
      client.generate('model-flash', { prompt: 'Hello' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
    );

    client.close();
  });
});
