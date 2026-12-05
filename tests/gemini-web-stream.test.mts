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
	SimpleStreamOptions,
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
	createSyntheticGenerateFetch,
	createTestCredential,
	sampleWebModel,
	withTempDir,
} from './helpers/gemini-web.ts';

test('createGeminiWebStream: full buffered text generation with balanced events and zero usage', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-gen-text',
      cookieHeader: '__Secure-1PSID=psid_val; __Secure-1PSIDTS=psidts_val',
    }));

    const fakeFetch = createSyntheticGenerateFetch('Hello from Gemini Web!');

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      messages: [{ role: 'user', content: 'Say hello', timestamp: 1000 }],
    };

    let responseSeen = false;
    let payloadSeen = false;
    const streamOptions: SimpleStreamOptions = {
      reasoning: 'high',
      onPayload: (payload, model) => {
        payloadSeen = true;
        assert.equal(model.id, piModel.id);
        assert.ok((payload as any).prompt.includes('Say hello'));
      },
      onResponse: (response, model) => {
        responseSeen = true;
        assert.equal(response.status, 200);
        assert.equal(model.id, piModel.id);
      },
    };

    const stream = streamFactory(piModel, context, streamOptions);
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    assert.equal(payloadSeen, true);
    assert.equal(responseSeen, true);

    // Verify balanced event sequence
    assert.equal(events[0].type, 'start');
    assert.equal(events[1].type, 'text_start');
    assert.equal(events[1].contentIndex, 0);
    assert.equal(events[2].type, 'text_delta');
    assert.equal(events[2].delta, 'Hello from Gemini Web!');
    assert.equal(events[3].type, 'text_end');
    assert.equal(events[3].content, 'Hello from Gemini Web!');
    assert.equal(events[4].type, 'done');
    assert.equal(events[4].reason, 'stop');

    // Verify final message result
    const finalMsg = await stream.result();
    assert.equal(finalMsg.role, 'assistant');
    assert.equal(finalMsg.stopReason, 'stop');
    assert.equal(finalMsg.providerThinkingLevel, 'high');
    assert.equal(finalMsg.content.length, 1);
    assert.equal((finalMsg.content[0] as any).text, 'Hello from Gemini Web!');
    assert.deepEqual(finalMsg.usage, {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });
  });
});

test('createGeminiWebStream: balanced thinking events then text with dynamic contentIndex', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-gen-thinking',
    }));

    const thinkingPayload =
      '<ctrl94>thought\nInvestigating query thoroughly...\n<ctrl95>\nHello with thinking!';

    const fakeFetch = createSyntheticGenerateFetch(thinkingPayload);

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);
    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      messages: [{ role: 'user', content: 'Say hello with thinking', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context, { reasoning: 'high' });
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Verify event sequence: start -> thinking (0) -> text (1) -> done
    assert.equal(events[0].type, 'start');

    assert.equal(events[1].type, 'thinking_start');
    assert.equal(events[1].contentIndex, 0);

    assert.equal(events[2].type, 'thinking_delta');
    assert.equal(events[2].contentIndex, 0);
    assert.equal(events[2].delta, 'Investigating query thoroughly...');

    assert.equal(events[3].type, 'thinking_end');
    assert.equal(events[3].contentIndex, 0);
    assert.equal(events[3].content, 'Investigating query thoroughly...');

    assert.equal(events[4].type, 'text_start');
    assert.equal(events[4].contentIndex, 1); // Dynamic contentIndex!

    assert.equal(events[5].type, 'text_delta');
    assert.equal(events[5].contentIndex, 1);
    assert.equal(events[5].delta, 'Hello with thinking!');

    assert.equal(events[6].type, 'text_end');
    assert.equal(events[6].contentIndex, 1);
    assert.equal(events[6].content, 'Hello with thinking!');

    assert.equal(events[7].type, 'done');
    assert.equal(events[7].reason, 'stop');

    const finalMsg = await stream.result();
    assert.equal(finalMsg.content.length, 2);
    assert.equal((finalMsg.content[0] as any).type, 'thinking');
    assert.equal((finalMsg.content[0] as any).thinking, 'Investigating query thoroughly...');
    assert.equal((finalMsg.content[1] as any).type, 'text');
    assert.equal((finalMsg.content[1] as any).text, 'Hello with thinking!');
    assert.equal(finalMsg.providerThinkingLevel, 'high');
  });
});

test('createGeminiWebStream: empty text response succeeds with stop reason stop', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-gen-empty',
    }));

    const fakeFetch = createSyntheticGenerateFetch('');

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      messages: [{ role: 'user', content: 'Empty test', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context);
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    assert.equal(events[0].type, 'start');
    assert.equal(events[1].type, 'text_start');
    assert.equal(events[2].type, 'text_end');
    assert.equal(events[2].content, '');
    assert.equal(events[3].type, 'done');
    assert.equal(events[3].reason, 'stop');

    const result = await stream.result();
    assert.equal(result.stopReason, 'stop');
    assert.equal((result.content[0] as any).text, '');
  });
});
