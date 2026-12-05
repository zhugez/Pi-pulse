// Integration tests for Gemini Web provider (Stage 3)
// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { Type } from 'typebox';
import type {
	Context,
	Model,
	Tool,
	Api,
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

const weatherTool: Tool = {
  name: 'get_weather',
  description: 'Get weather for a location',
  parameters: Type.Object({
    location: Type.String(),
  }),
};

test('createGeminiWebStream: thoughts with tool envelope ignores tool-like JSON in thinking and executes validated tool calls', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-gen-think-tool',
    }));

    // Thinking contains tool-looking JSON that must NOT be executed
    const thinkingAndToolPayload =
      '<ctrl94>thought\nI could call this: {"tool_calls": [{"name": "fake_tool", "arguments": {}}]}\n<ctrl95>\n' +
      JSON.stringify({
        tool_calls: [{ name: 'get_weather', arguments: { location: 'Madrid' } }],
      });

    const fakeFetch = createSyntheticGenerateFetch(thinkingAndToolPayload);

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);
    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      tools: [weatherTool],
      messages: [{ role: 'user', content: 'What is the weather in Madrid?', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context, { reasoning: 'medium' });
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Thinking block emitted at contentIndex 0
    assert.equal(events[1].type, 'thinking_start');
    assert.equal(events[1].contentIndex, 0);
    assert.equal(events[3].type, 'thinking_end');
    assert.equal(events[3].contentIndex, 0);
    assert.match(events[3].content, /I could call this/);

    // Tool call emitted at contentIndex 1 (only valid advertised get_weather!)
    assert.equal(events[4].type, 'toolcall_start');
    assert.equal(events[4].contentIndex, 1);
    assert.equal(events[6].type, 'toolcall_end');
    assert.equal(events[6].contentIndex, 1);
    assert.equal(events[6].toolCall.name, 'get_weather');
    assert.deepEqual(events[6].toolCall.arguments, { location: 'Madrid' });

    assert.equal(events[7].type, 'done');
    assert.equal(events[7].reason, 'toolUse');

    const finalMsg = await stream.result();
    assert.equal(finalMsg.content.length, 2);
    assert.equal(finalMsg.content[0].type, 'thinking');
    assert.equal(finalMsg.content[1].type, 'toolCall');
    assert.equal((finalMsg.content[1] as any).name, 'get_weather');
  });
});

test('createGeminiWebStream: bad final tool batch with thoughts does not leak executable calls', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-bad-tool-think',
    }));

    // Thoughts present, but final tool envelope is invalid (missing required location param)
    const badToolPayload =
      '<ctrl94>thought\nSome thoughts before bad call\n<ctrl95>\n' +
      JSON.stringify({
        tool_calls: [{ name: 'get_weather', arguments: {} }],
      });

    const fakeFetch = createSyntheticGenerateFetch(badToolPayload);

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);
    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      tools: [weatherTool],
      messages: [{ role: 'user', content: 'Bad call test', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context, { reasoning: 'low' });
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Must terminate with error without leaking executable tool calls
    assert.equal(events[0].type, 'start');
    const lastEvent = events[events.length - 1];
    assert.equal(lastEvent.type, 'error');
    assert.equal(lastEvent.reason, 'error');
    assert.match(lastEvent.error.errorMessage, /schema validation failed|tool.*error/i);

    const result = await stream.result();
    assert.equal(result.stopReason, 'error');
    assert.equal(result.content.some((c: any) => c.type === 'toolCall'), false);
  });
});

test('createGeminiWebStream: tool calling with Pi schema validation and multi-turn transcript replay', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-gen-tool',
    }));

    const toolCallJson = JSON.stringify({
      tool_calls: [
        { name: 'get_weather', arguments: { location: 'Amsterdam' } },
      ],
    });

    const fakeFetch = createSyntheticGenerateFetch(toolCallJson);

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);
    const piModel = toPiModel(sampleWebModel);

    // Turn 1: user asks for weather, model responds with tool call
    const context1: Context = {
      systemPrompt: 'You are a helpful assistant.',
      tools: [weatherTool],
      messages: [{ role: 'user', content: 'What is the weather in Amsterdam?', timestamp: 1000 }],
    };

    let observedFrame = false;
    const stream1 = streamFactory(piModel, context1, {
      onProviderStreamEvent: async (_event: unknown, model: Model<Api>) => {
        observedFrame = true;
        assert.equal(model.id, piModel.id);
      },
    } as any);

    const events1: any[] = [];
    for await (const event of stream1) {
      events1.push(event);
    }

    assert.equal(observedFrame, true);
    assert.equal(events1[0].type, 'start');
    assert.equal(events1[1].type, 'toolcall_start');
    assert.equal(events1[2].type, 'toolcall_delta');
    assert.equal(events1[3].type, 'toolcall_end');
    assert.equal(events1[3].toolCall.name, 'get_weather');
    assert.deepEqual(events1[3].toolCall.arguments, { location: 'Amsterdam' });
    assert.equal(events1[4].type, 'done');
    assert.equal(events1[4].reason, 'toolUse');

    const result1 = await stream1.result();
    assert.equal(result1.stopReason, 'toolUse');
    assert.equal(result1.content.length, 1);
    const callBlock = result1.content[0] as any;
    assert.equal(callBlock.type, 'toolCall');
    assert.equal(callBlock.name, 'get_weather');

    // Turn 2: replay previous assistant tool call and toolResult in transcript
    const context2: Context = {
      systemPrompt: 'You are a helpful assistant.',
      tools: [weatherTool],
      messages: [
        { role: 'user', content: 'What is the weather in Amsterdam?', timestamp: 1000 },
        result1,
        {
          role: 'toolResult',
          toolCallId: callBlock.id,
          content: 'Sunny, 20C',
          isError: false,
          timestamp: 2000,
        } as any,
      ],
    };

    let promptReplayed = '';
    const stream2 = streamFactory(piModel, context2, {
      onPayload: (payload: any) => {
        promptReplayed = payload.prompt;
      },
    });

    for await (const _event of stream2) {
      // consume
    }

    assert.ok(promptReplayed.includes('Amsterdam'));
    assert.ok(promptReplayed.includes('Sunny, 20C'));
  });
});

test('createGeminiWebStream: malformed tool envelope fails stream with error code tools', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-bad-tool',
    }));

    // Model outputs tool_calls with missing required parameter 'location'
    const badToolJson = JSON.stringify({
      tool_calls: [{ name: 'get_weather', arguments: {} }],
    });

    const fakeFetch = createSyntheticGenerateFetch(badToolJson);

    const client = createGeminiWebClient(store, { fetch: fakeFetch });
    const streamFactory = createGeminiWebStream(() => client);

    const piModel = toPiModel(sampleWebModel);
    const context: Context = {
      tools: [weatherTool],
      messages: [{ role: 'user', content: 'Bad tool test', timestamp: 1000 }],
    };

    const stream = streamFactory(piModel, context);
    const events: any[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Must emit start (from onResponse) then error
    assert.equal(events[0].type, 'start');
    const errEvent = events[events.length - 1];
    assert.equal(errEvent.type, 'error');
    assert.equal(errEvent.reason, 'error');
    assert.match(errEvent.error.errorMessage, /schema validation failed|tool.*error/i);

    const result = await stream.result();
    assert.equal(result.stopReason, 'error');
  });
});
