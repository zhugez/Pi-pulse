// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import {
	CookieCredentialStore,
} from '../extensions/gemini-web/auth.ts';
import {
	createDefaultFetchTransport,
	createGeminiWebClient,
} from '../extensions/gemini-web/client.ts';
import {
	GeminiWebError,
	type WebModel,
} from '../extensions/gemini-web/protocol.ts';
import {
	createTestCredential,
	makeSyntheticBootstrapHtml,
	withTempDir,
} from './helpers/gemini-web.ts';

test('GeminiWebClient: bounded body enforcement cancels oversized streams', async () => {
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
      revision: 'rev-bound-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      models: [model],
    }));

    let readerCancelled = false;
    const hugeChunk = new Uint8Array(1024 * 1024); // 1 MiB chunk

    const mockOversizedFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/u/0/app?hl=en')) {
        return new Response(makeSyntheticBootstrapHtml(), {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }

      // Stream that exceeds 16 MiB
      let chunksSent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (chunksSent < 20) {
            chunksSent++;
            controller.enqueue(hugeChunk);
          } else {
            controller.close();
          }
        },
        cancel() {
          readerCancelled = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const client = createGeminiWebClient(store, {
      fetch: mockOversizedFetch,
      now: () => 1000000,
    });

    await assert.rejects(
      client.generate(model.id, { prompt: 'Large body test' }),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'protocol',
    );
    assert.equal(readerCancelled, true);

    client.close();
  });
});

test('default transport: supports oversized (>16KiB, <64KiB) response headers, dispatcher cleanup, and injected-fetch precedence', async () => {
  // 1. Local HTTP fixture returning 25KiB header
  const server = createServer((_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/plain',
      'x-oversized-header': 'x'.repeat(25 * 1024),
    });
    res.end('oversized-headers-ok');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  const targetUrl = `http://127.0.0.1:${port}`;

  const transport = createDefaultFetchTransport();
  try {
    // Standard globalThis.fetch fails with UND_ERR_HEADERS_OVERFLOW
    let globalFailed = false;
    try {
      await globalThis.fetch(targetUrl);
    } catch (err: any) {
      globalFailed = true;
      assert.equal(err.cause?.code, 'UND_ERR_HEADERS_OVERFLOW');
    }
    assert.equal(globalFailed, true);

    // Default transport with 64KiB header support succeeds
    const res = await transport.fetch(targetUrl);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(body, 'oversized-headers-ok');
  } finally {
    await transport.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 2. Injected-fetch precedence: dependencies.fetch and options.fetch are preserved without private wrapping
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const model: WebModel = {
      id: 'models/gemini-transport-test',
      name: 'Gemini Transport Test',
      capacity: 1,
      capacityField: 13,
      modelNumber: 1,
    };
    await store.save(createTestCredential({
      revision: 'rev-tp-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      updatedAt: 1000,
      models: [model],
    }));

    let depFetchCalls = 0;
    const depFetch = (async () => {
      depFetchCalls++;
      return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
    }) as any;

    let optFetchCalls = 0;
    const optFetch = (async () => {
      optFetchCalls++;
      return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
    }) as any;

    const client = createGeminiWebClient(store, { fetch: depFetch });
    const fakeBootstrapOpt = (client as any).doBootstrap(
      createTestCredential({
        revision: 'rev-tp-1',
        cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
        updatedAt: 1000,
        models: [model],
      }),
      { fetch: optFetch },
    );

    await fakeBootstrapOpt;
    assert.equal(optFetchCalls, 1);
    assert.equal(depFetchCalls, 0);

    // Client close() cleans up default transport idempotently without throwing
    client.close();
    client.close();
  });
});
