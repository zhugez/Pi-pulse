// Integration tests for Gemini Web provider (Stage 3)
// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import type {
	Context,
} from '@earendil-works/pi-ai';
import {
	CookieCredentialStore,
} from '../extensions/gemini-web/auth.ts';
import {
	createGeminiWebClient,
} from '../extensions/gemini-web/client.ts';
import {
	toPiModel,
} from '../extensions/gemini-web/index.ts';
import {
  createGeminiWebStream,
} from '../extensions/gemini-web/stream.ts';
import {
	createTestCredential,
	makeSyntheticBootstrapHtml,
	sampleWebModel,
	withTempDir,
} from './helpers/gemini-web.ts';

test('createGeminiWebStream: abort signal terminates stream cleanly with stopReason aborted', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-abort',
    }));

    const abortController = new AbortController();

    const fakeFetch = (async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('gemini.google.com/u/0/app')) {
        return new Response(makeSyntheticBootstrapHtml(), { status: 200 });
      }
      if (u.includes('StreamGenerate')) {
        abortController.abort();
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      throw new Error(`Unexpected fetch: ${u}`);
    }) as any;

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      messages: [{ role: 'user', content: 'Abort me', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context, {
      signal: abortController.signal,
    });

    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    const errEvent = events[events.length - 1];
    assert.equal(errEvent.type, 'error');
    assert.equal(errEvent.reason, 'aborted');
    assert.match(errEvent.error.errorMessage, /aborted/i);

    const result = await stream.result();
    assert.equal(result.stopReason, 'aborted');
  });
});

test('createGeminiWebStream: unsupported image input terminates with safe error before start', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const client = createGeminiWebClient(store);
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const contextWithImage: Context = {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', data: 'synthetic_img', mimeType: 'image/png' }],
          timestamp: 1000,
        } as any,
      ],
    };

    const stream = streamFactory(piModel, contextWithImage);
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Terminated directly with error before start
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'error');
    assert.equal(events[0].reason, 'error');
    assert.match(events[0].error.errorMessage, /unsupported/i);

    const result = await stream.result();
    assert.equal(result.stopReason, 'error');
  });
});

test('createGeminiWebStream: unsupported reasoning levels, deferred, or token budgets fail with safe error before network', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const client = createGeminiWebClient(store);
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      messages: [{ role: 'user', content: 'Unsupported test', timestamp: 1000 }],
    };

    // 1. Literal 'off' fails safely (cannot disable backend reasoning)
    {
      const stream = streamFactory(piModel, context, { reasoning: 'off' as any });
      const events: any[] = [];
      for await (const event of stream) events.push(event);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'error');
      assert.match(events[0].error.errorMessage, /unsupported/i);
    }

    // 2. Unsupported level 'xhigh'
    {
      const stream = streamFactory(piModel, context, { reasoning: 'xhigh' as any });
      const events: any[] = [];
      for await (const event of stream) events.push(event);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'error');
      assert.match(events[0].error.errorMessage, /unsupported/i);
    }

    // 3. Deferred execution
    {
      const stream = streamFactory(piModel, context, { deferred: true } as any);
      const events: any[] = [];
      for await (const event of stream) events.push(event);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'error');
      assert.match(events[0].error.errorMessage, /unsupported/i);
    }

    // 4. Token budgets
    {
      const stream = streamFactory(piModel, context, { thinkingBudgets: {} } as any);
      const events: any[] = [];
      for await (const event of stream) events.push(event);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'error');
      assert.match(events[0].error.errorMessage, /unsupported/i);
    }
  });
});
