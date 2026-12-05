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
  makeSyntheticDiscoveryPayload,
  makeSyntheticGenerationPayload,
  withTempDir,
} from './helpers/gemini-web.ts';

test('GeminiWebClient: fresh bootstrap cookies persisted, used in generation, and restart retains it', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-cookie-test',
      name: 'Gemini Cookie Test',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    await store.save(createTestCredential({
      revision: 'rev-cookie-1',
      cookieHeader: '__Secure-1PSID=initial_psid; __Secure-1PSIDTS=initial_ts',
      models: [model],
    }));

    let generateSentCookie = '';
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      if (u.includes('gemini.google.com/u/0/app')) {
        const resHeaders = new Headers();
        // Google bootstrap sets refreshed __Secure-1PSIDTS
        resHeaders.append(
          'set-cookie',
          '__Secure-1PSIDTS=refreshed_ts_123; Domain=.google.com; Path=/; Secure; HttpOnly',
        );
        return new Response(makeSyntheticBootstrapHtml(), {
          status: 200,
          headers: resHeaders,
        });
      }
      if (u.includes('StreamGenerate')) {
        generateSentCookie = (init?.headers as Record<string, string>)?.Cookie ?? '';
        return new Response(makeSyntheticGenerationPayload('cookie response'), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    }) as any;

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const gen = await client.generate(model.id, { prompt: 'test cookies' });
    assert.equal(gen.text, 'cookie response');

    // 1. Generation request used the refreshed cookie!
    assert.match(generateSentCookie, /__Secure-1PSIDTS=refreshed_ts_123/);

    // 2. Stored credential retains the refreshed cookie
    const updatedCred = await store.read();
    assert.ok(updatedCred);
    assert.match(updatedCred.cookieHeader, /__Secure-1PSIDTS=refreshed_ts_123/);

    // 3. Restarted client from store uses the refreshed cookie
    const restartedClient = createGeminiWebClient(store, { fetch: fakeFetch });
    await restartedClient.generate(model.id, { prompt: 'test restart' });
    assert.match(generateSentCookie, /__Secure-1PSIDTS=refreshed_ts_123/);
  });
});

test('GeminiWebClient: adversarial Set-Cookie domain, path, Max-Age precedence, and auth deletion fail-closed', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-cookie-adv',
      name: 'Gemini Cookie Adv',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };

    // 1. Host-only accounts cookie and path-restricted rotation cookies are rejected
    {
      await store.save(createTestCredential({
        revision: 'rev-adv-1',
        cookieHeader: '__Secure-1PSID=psid_v; __Secure-1PSIDTS=psidts_v',
        updatedAt: 1000,
        models: [model],
      }));

      const fakeFetch = (async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('accounts.google.com/RotateCookies')) {
          const headers = new Headers();
          // Host-only cookie to accounts.google.com (no Domain=.google.com): MUST NOT be merged
          headers.append('set-cookie', '__Host-GAPS=secret_gaps; Path=/; Secure');
          // Path-restricted cookie: MUST NOT be merged
          headers.append(
            'set-cookie',
            '__Secure-1PSIDTS=new_ts; Domain=.google.com; Path=/RotateCookies; Secure',
          );
          // Valid rotated cookie
          headers.append(
            'set-cookie',
            '__Secure-3PSIDTS=valid_3ts; Domain=.google.com; Path=/; Secure',
          );
          return new Response('[000,"0"]', { status: 200, headers });
        }
        if (u.includes('gemini.google.com/u/0/app')) {
          return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
        }
        if (u.includes('batchexecute')) {
          return new Response(makeSyntheticDiscoveryPayload([model]), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      }) as any;

      const client = createGeminiWebClient(store, {
        fetch: fakeFetch,
        now: () => 1000 + 25 * 3600 * 1000, // 25 hours later, triggers rotation
      });

      await client.refresh();

      const cred = await store.read();
      assert.ok(cred);
      assert.doesNotMatch(cred.cookieHeader, /__Host-GAPS/);
      assert.doesNotMatch(cred.cookieHeader, /new_ts/); // Path=/RotateCookies rejected
      assert.match(cred.cookieHeader, /__Secure-3PSIDTS=valid_3ts/);
    }

    // 2. Auth deletion fail-closed: if rotation or bootstrap deletes __Secure-1PSIDTS, fail closed with auth error
    {
      const fakeFetchDelete = (async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('gemini.google.com/u/0/app')) {
          const headers = new Headers();
          // Adversarial server deletes __Secure-1PSIDTS via Max-Age=0
          headers.append(
            'set-cookie',
            '__Secure-1PSIDTS=; Max-Age=0; Domain=.google.com; Path=/; Secure',
          );
          return new Response(makeSyntheticBootstrapHtml(), { status: 200, headers });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      }) as any;

      const client = createGeminiWebClient(store, { fetch: fakeFetchDelete });
      await assert.rejects(
        client.generate(model.id, { prompt: 'test' }),
        (err: unknown) => err instanceof GeminiWebError && err.code === 'auth',
      );
    }
  });
});
