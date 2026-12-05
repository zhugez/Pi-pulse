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
	type GeminiWebClient,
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

test('GeminiWebClient: abort signal and close() abort in-flight requests and prevent new operations', async () => {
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
    await store.save(createTestCredential({
      revision: 'rev-abort-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      models: [model],
    }));

    // 1. Caller abort signal before call
    const preAborted = AbortSignal.abort(new Error('Caller cancelled'));
    const client = createGeminiWebClient(store);
    await assert.rejects(
      client.generate(model.id, { prompt: 'Hello' }, { signal: preAborted }),
      (err: unknown) => err instanceof Error && err.message === 'Caller cancelled',
    );

    // 2. Client close() aborts and rejects further calls with 'closed'
    client.close();
    await assert.rejects(
      client.refresh(),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'closed',
    );
    await assert.rejects(
      client.generate(model.id, { prompt: 'Hello' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'closed',
    );
  });
});

test('GeminiWebClient: AsyncMutex.acquire abort bug regression - waiter 2 rejects promptly while waiter 1 blocked, waiter 3 proceeds', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-mutex-test',
      name: 'Gemini Mutex Test',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    await store.save(createTestCredential({
      revision: 'rev-mutex-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      models: [model],
    }));

    let resolveFirstBootstrap: (res: Response) => void;
    const firstBootstrapPromise = new Promise<Response>((resolve) => {
      resolveFirstBootstrap = resolve;
    });

    let bootstrapCalls = 0;
    const fakeFetch = (async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('gemini.google.com/u/0/app')) {
        bootstrapCalls++;
        if (bootstrapCalls === 1) {
          return firstBootstrapPromise;
        }
        return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
      }
      if (u.includes('StreamGenerate')) {
        return new Response(makeSyntheticGenerationPayload('success'), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    }) as any;

    const client = createGeminiWebClient(store, { fetch: fakeFetch });

    // Waiter 1: acquires lock, blocked waiting for firstBootstrapPromise
    const call1 = client.generate(model.id, { prompt: 'call1' });

    // Wait a tick so waiter 1 acquires lock and calls fetch
    await new Promise((r) => setTimeout(r, 20));

    // Waiter 2: queued in AsyncMutex, will be aborted
    const abort2 = new AbortController();
    const call2 = client.generate(model.id, { prompt: 'call2' }, { signal: abort2.signal });

    // Waiter 3: queued in AsyncMutex, healthy
    const call3 = client.generate(model.id, { prompt: 'call3' });

    // Abort waiter 2
    abort2.abort(new Error('Abort waiter 2'));

    // Assert waiter 2 rejects promptly while waiter 1 is STILL blocked!
    await assert.rejects(call2, (err: unknown) => err instanceof Error && err.message === 'Abort waiter 2');

    // Waiter 1 is still pending
    resolveFirstBootstrap!(new Response(makeSyntheticBootstrapHtml(), { status: 200 }));
    const res1 = await call1;
    assert.equal(res1.text, 'success');

    // Waiter 3 proceeds and resolves
    const res3 = await call3;
    assert.equal(res3.text, 'success');
  });
});

test('GeminiWebClient: HTTP cancellation and timeout lifetime with hanging body', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const model: WebModel = {
      id: 'models/gemini-hang-test',
      name: 'Gemini Hang Test',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    await store.save(createTestCredential({
      revision: 'rev-hang-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      models: [model],
    }));

    function createHangingStream(): ReadableStream<Uint8Array> {
      return new ReadableStream({
        start() {
          // Never emits chunks or closes
        },
      });
    }

    // 1. Caller abort on hanging body
    {
      const abortCtrl = new AbortController();
      let streamGenerateAttempts = 0;

      const fakeFetch = (async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('gemini.google.com/u/0/app')) {
          return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
        }
        if (u.includes('StreamGenerate')) {
          streamGenerateAttempts++;
          // Trigger caller abort shortly after headers return
          setTimeout(() => abortCtrl.abort(new Error('Caller cancelled during body')), 20);
          return new Response(createHangingStream(), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      }) as any;

      const client = createGeminiWebClient(store, { fetch: fakeFetch });
      await assert.rejects(
        client.generate(model.id, { prompt: 'test' }, { signal: abortCtrl.signal }),
        (err: unknown) => err instanceof Error && err.message === 'Caller cancelled during body',
      );
      // No generation replay!
      assert.equal(streamGenerateAttempts, 1);
    }

    // 2. Timeout on hanging body
    {
      let streamGenerateAttempts = 0;
      const fakeFetch = (async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('gemini.google.com/u/0/app')) {
          return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
        }
        if (u.includes('StreamGenerate')) {
          streamGenerateAttempts++;
          return new Response(createHangingStream(), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      }) as any;

      const client = createGeminiWebClient(store, { fetch: fakeFetch });
      await assert.rejects(
        client.generate(model.id, { prompt: 'test' }, { timeoutMs: 50 }),
        (err: unknown) => err instanceof GeminiWebError && err.code === 'network',
      );
      assert.equal(streamGenerateAttempts, 1);
    }

    // 3. Client close() on hanging body
    {
      let clientRef: GeminiWebClient;
      let streamGenerateAttempts = 0;
      const fakeFetch = (async (url: string | URL) => {
        const u = url.toString();
        if (u.includes('gemini.google.com/u/0/app')) {
          return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
        }
        if (u.includes('StreamGenerate')) {
          streamGenerateAttempts++;
          setTimeout(() => clientRef.close(), 20);
          return new Response(createHangingStream(), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      }) as any;

      const client = createGeminiWebClient(store, { fetch: fakeFetch });
      clientRef = client;
      await assert.rejects(
        client.generate(model.id, { prompt: 'test' }),
        (err: unknown) => err instanceof GeminiWebError && err.code === 'closed',
      );
      assert.equal(streamGenerateAttempts, 1);
    }
  });
});
