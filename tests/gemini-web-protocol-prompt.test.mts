import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Context, Tool } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import {
	GeminiWebError,
	preparePrompt,
} from '../extensions/gemini-web/protocol.ts';
import { weatherTool } from './helpers/gemini-web-protocol.ts';

test('preparePrompt: canonical Pi shapes, replaying system messages, all-tools-removed authoritative replay', () => {
  // 1. All tools removed in transcript: transcript wins over legacy context.tools
  const ctxToolsRemoved: Context = {
    systemPrompt: 'Legacy prompt',
    tools: [weatherTool], // legacy tools present
    messages: [
      {
        role: 'system',
        content: 'Base system prompt',
        toolsAdded: [weatherTool],
      } as any,
      {
        role: 'system',
        content: 'Removing tools now',
        toolsRemoved: [{ name: 'get_weather' }],
      } as any,
      {
        role: 'user',
        content: 'What is the weather?',
      },
    ],
  };

  const prep1 = preparePrompt(ctxToolsRemoved, 'auto');
  // Tools removed in transcript means resolved tools are EMPTY!
  // Legacy context.tools MUST NOT be resurrected!
  assert.equal(prep1.tools.length, 0);
  assert.match(prep1.payload.prompt, /Base system prompt/);
  assert.match(prep1.payload.prompt, /Removing tools now/);
  // Bridge instructions must NOT be present when tools are empty
  assert.doesNotMatch(prep1.payload.prompt, /RESPONSE FORMAT INSTRUCTIONS/);

  // 2. Section patching and null deletion in system messages
  const ctxSections: Context = {
    messages: [
      {
        role: 'system',
        content: 'Base prompt',
        sections: { sectionA: 'Content A', sectionB: 'Content B' },
      } as any,
      {
        role: 'system',
        content: 'Update prompt',
        sections: { sectionA: 'Updated A', sectionB: null }, // sectionB deleted!
      } as any,
    ],
  };
  const prep2 = preparePrompt(ctxSections);
  assert.match(prep2.payload.prompt, /## sectionA\n\nUpdated A/);
  assert.doesNotMatch(prep2.payload.prompt, /Content B/);

  // 3. toolChoice 'none' disables bridge even with active tools
  const ctxWithTools: Context = {
    messages: [
      {
        role: 'system',
        content: 'System with tools',
        toolsAdded: [weatherTool],
      } as any,
      {
        role: 'user',
        content: 'Hello',
      },
    ],
  };
  const prepChoiceNone = preparePrompt(ctxWithTools, 'none');
  assert.equal(prepChoiceNone.tools.length, 0);
  assert.doesNotMatch(prepChoiceNone.payload.prompt, /RESPONSE FORMAT INSTRUCTIONS/);
});

test('preparePrompt: canonical Pi content toolCall blocks, stopReason aborted/error skipping, and orphan toolResult', () => {
  const ctx: Context = {
    messages: [
      {
        role: 'user',
        content: 'First question',
      },
      // Successful assistant turn with canonical content block type:'toolCall'
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking weather' },
          {
            type: 'toolCall',
            id: 'call_success_1',
            name: 'get_weather',
            arguments: { location: 'Tokyo' },
          },
        ],
        stopReason: 'toolUse',
      } as any,
      // Canonical toolResult message
      {
        role: 'toolResult',
        toolCallId: 'call_success_1',
        toolName: 'get_weather',
        content: [{ type: 'text', text: 'Sunny 20C' }],
        isError: false,
      } as any,
      // Aborted assistant turn with tool call -> should be skipped along with its result!
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call_aborted_2',
            name: 'get_weather',
            arguments: { location: 'London' },
          },
        ],
        stopReason: 'aborted',
      } as any,
      {
        role: 'toolResult',
        toolCallId: 'call_aborted_2',
        toolName: 'get_weather',
        content: [{ type: 'text', text: 'User aborted' }],
        isError: true,
      } as any,
      // Error assistant turn -> should be skipped
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'An error occurred' }],
        stopReason: 'error',
      } as any,
      // Orphan toolResult (from compaction or foreign provider) -> preserved as context
      {
        role: 'toolResult',
        toolCallId: 'call_orphan_3',
        toolName: 'calculate',
        content: [{ type: 'text', text: '42' }],
        isError: false,
      } as any,
      {
        role: 'user',
        content: 'Final question',
      },
    ],
  };

  const prep = preparePrompt(ctx);
  const prompt = prep.payload.prompt;

  // Preserved successful call and result
  assert.match(prompt, /call_success_1/);
  assert.match(prompt, /Sunny 20C/);

  // Skipped aborted call and associated result
  assert.doesNotMatch(prompt, /call_aborted_2/);
  assert.doesNotMatch(prompt, /User aborted/);

  // Skipped error assistant content
  assert.doesNotMatch(prompt, /An error occurred/);

  // Preserved orphan toolResult
  assert.match(prompt, /call_orphan_3/);
  assert.match(prompt, /42/);

  // Reject actual image blocks in messages with unsupported error
  const ctxWithImage: Context = {
    messages: [
      {
        role: 'user',
        content: [{ type: 'image', data: 'abc' } as any],
        timestamp: 0,
      },
    ],
  };
  assert.throws(() => preparePrompt(ctxWithImage), (err: any) => err instanceof GeminiWebError && err.code === 'unsupported');

  // Tool schema and tool call arguments containing { type: 'image' } are NOT rejected as unsupported
  const toolWithImageType: Tool = {
    name: 'classify_media',
    description: 'Classify media files',
    parameters: Type.Object({
      type: Type.String(),
    }),
  };
  const ctxWithToolArg: Context = {
    tools: [toolWithImageType],
    messages: [
      {
        role: 'user',
        content: 'Classify this input',
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call_media_1',
            name: 'classify_media',
            arguments: { type: 'image' },
          },
        ],
      } as any,
    ],
  };
  const prepWithToolArg = preparePrompt(ctxWithToolArg);
  assert.match(prepWithToolArg.payload.prompt, /classify_media/);
});
