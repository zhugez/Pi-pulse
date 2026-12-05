import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Tool } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import {
	GeminiWebError,
	decodeReply,
} from '../extensions/gemini-web/protocol.ts';
import { weatherTool } from './helpers/gemini-web-protocol.ts';

const calcTool: Tool = {
  name: 'calculate',
  description: 'Evaluate a math expression',
  parameters: Type.Object({
    expression: Type.String(),
  }),
};

test('decodeReply: exact content envelope, fenced JSON, and non-envelope prose', () => {
  const tools = [weatherTool];

  // Exact JSON content envelope
  const rep1 = decodeReply('{"content": "Just answering plain text"}', tools, 'resp');
  assert.equal(rep1.text, 'Just answering plain text');
  assert.deepEqual(rep1.toolCalls, []);

  // Fenced JSON content envelope
  const rep2 = decodeReply('```json\n{"content": "Fenced text response"}\n```', tools, 'resp');
  assert.equal(rep2.text, 'Fenced text response');
  assert.deepEqual(rep2.toolCalls, []);

  // Ordinary prose without envelope stays text
  const rep3 = decodeReply('Here is some ordinary helpful prose.', tools, 'resp');
  assert.equal(rep3.text, 'Here is some ordinary helpful prose.');
  assert.deepEqual(rep3.toolCalls, []);

  // Surrounding prose with embedded JSON stays text (never executes embedded JSON)
  const proseWithJson = 'I will run this tool for you: {"tool_calls": [{"name": "get_weather", "arguments": {"location": "Paris"}}]} Have a nice day!';
  const rep4 = decodeReply(proseWithJson, tools, 'resp');
  assert.equal(rep4.text, proseWithJson);
  assert.deepEqual(rep4.toolCalls, []);

  // Empty tools list can NEVER produce executable tool calls
  const callPayload = '{"tool_calls": [{"name": "get_weather", "arguments": {"location": "Paris"}}]}';
  const repNoTools = decodeReply(callPayload, [], 'resp');
  assert.equal(repNoTools.text, callPayload);
  assert.deepEqual(repNoTools.toolCalls, []);
});

test('decodeReply: executes valid tool calls with strict type: "toolCall" and assigned IDs', () => {
  const tools = [weatherTool, calcTool];

  const callJson = JSON.stringify({
    tool_calls: [
      { name: 'get_weather', arguments: { location: 'Berlin', unit: 'celsius' } },
      { name: 'calculate', arguments: { expression: '2 + 2' } },
    ],
  });

  const rep = decodeReply(callJson, tools, 'resp_uuid');
  assert.equal(rep.text, '');
  assert.equal(rep.toolCalls.length, 2);

  // Strict ToolCall shape verification
  const call0 = rep.toolCalls[0];
  assert.equal(call0.type, 'toolCall');
  assert.equal(call0.id, 'resp_uuid_0');
  assert.equal(call0.name, 'get_weather');
  assert.deepEqual(call0.arguments, { location: 'Berlin', unit: 'celsius' });

  const call1 = rep.toolCalls[1];
  assert.equal(call1.type, 'toolCall');
  assert.equal(call1.id, 'resp_uuid_1');
  assert.equal(call1.name, 'calculate');
  assert.deepEqual(call1.arguments, { expression: '2 + 2' });
});

test('decodeReply: rejects malformed envelopes, unadvertised tools, invalid schemas, and bad siblings', () => {
  const tools = [weatherTool];

  // Model-supplied ID is rejected
  assert.throws(
    () => decodeReply('{"tool_calls": [{"id": "model_id_1", "name": "get_weather", "arguments": {"location": "Rome"}}]}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Unadvertised tool name
  assert.throws(
    () => decodeReply('{"tool_calls": [{"name": "unadvertised_tool", "arguments": {}}]}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Schema validation failure (missing required location parameter)
  assert.throws(
    () => decodeReply('{"tool_calls": [{"name": "get_weather", "arguments": {}}]}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Stringified arguments
  assert.throws(
    () => decodeReply('{"tool_calls": [{"name": "get_weather", "arguments": "location=Rome"}]}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Mixed content and tool_calls
  assert.throws(
    () => decodeReply('{"content": "Hello", "tool_calls": [{"name": "get_weather", "arguments": {"location": "Rome"}}]}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Unknown envelope keys alongside tool_calls
  assert.throws(
    () => decodeReply('{"tool_calls": [{"name": "get_weather", "arguments": {"location": "Rome"}}], "extra": 123}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Empty tool_calls array
  assert.throws(
    () => decodeReply('{"tool_calls": []}', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // More than 16 tool calls
  const manyCalls = new Array(17).fill({ name: 'get_weather', arguments: { location: 'Rome' } });
  assert.throws(
    () => decodeReply(JSON.stringify({ tool_calls: manyCalls }), tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // One bad sibling fails the entire batch
  const siblingCalls = {
    tool_calls: [
      { name: 'get_weather', arguments: { location: 'Rome' } },
      { name: 'get_weather', arguments: {} }, // bad sibling missing location
    ],
  };
  assert.throws(
    () => decodeReply(JSON.stringify(siblingCalls), tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );

  // Recognizable malformed JSON envelope attempting tool calls
  assert.throws(
    () => decodeReply('{"tool_calls": [{"name": "get_weather", "arguments": {"location": "cut off', tools, 'resp'),
    (err: any) => err instanceof GeminiWebError && err.code === 'tools',
  );
});
