import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	GeminiWebError,
	parseGeneration,
} from '../extensions/gemini-web/protocol.ts';

test('parseGeneration: extracts classic candidate text, numbered updates, cumulative updates, and detects BardErrorInfo', () => {
  // Classic candidate snapshot
  const classicFrame = [
    ['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['Hello from classic']]]])],
  ];
  const gen1 = parseGeneration([classicFrame]);
  assert.equal(gen1.text, 'Hello from classic');

  // Numbered payload update at payload[2]["7"]
  const numberedFrame = [
    ['wrb.fr', null, JSON.stringify([null, ['c_1', 'r_1'], { '7': ['Hello from numbered'] }])],
  ];
  const gen2 = parseGeneration([numberedFrame]);
  assert.equal(gen2.text, 'Hello from numbered');

  // Cumulative updates: last snapshot wins, including valid empty string
  const cumulativeFrames = [
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['First snapshot']]]])]],
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['Second snapshot']]]])]],
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['']]]])]],
  ];
  const gen3 = parseGeneration(cumulativeFrames);
  assert.equal(gen3.text, '');

  // Legitimate reply text mentioning "BardErrorInfo" succeeds without error
  const textMentionsBardErrorFrame = [
    [
      'wrb.fr',
      null,
      JSON.stringify([
        null,
        null,
        null,
        null,
        [['rc_1', ['Here is an explanation of BardErrorInfo error handling.']]],
      ]),
    ],
  ];
  const genMention = parseGeneration([textMentionsBardErrorFrame]);
  assert.equal(
    genMention.text,
    'Here is an explanation of BardErrorInfo error handling.',
  );

  // Structured BardErrorInfo tag in item[5] throws protocol error, even if earlier frames had text
  const errorFrames = [
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['Partial text']]]])]],
    [['wrb.fr', null, null, null, null, [13, null, [['type.googleapis.com/assistant.boq.bard.application.BardErrorInfo', [1152]]]]]],
  ];
  assert.throws(() => parseGeneration(errorFrames), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');

  // Missing text throws protocol error
  assert.throws(() => parseGeneration([[ ['wrb.fr', null, '[]'] ]]), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');

  // Thoughts extraction: marked thoughts + answer
  const thoughtsAndAnswerFrame = [
    [
      'wrb.fr',
      null,
      JSON.stringify([
        null,
        null,
        null,
        null,
        [['rc_1', ['<ctrl94>thought\nInvestigating query thoroughly\n<ctrl95>\nFinal response text']]],
      ]),
    ],
  ];
  const genThoughts = parseGeneration([thoughtsAndAnswerFrame]);
  assert.equal(genThoughts.thinking, 'Investigating query thoroughly');
  assert.equal(genThoughts.text, 'Final response text');

  // Bare marker variant (<ctrl94> without 'thought')
  const bareMarkerFrame = [
    [
      'wrb.fr',
      null,
      JSON.stringify([
        null,
        null,
        null,
        null,
        [['rc_1', ['<ctrl94>\nBare marker thinking\n<ctrl95>\nDone']]],
      ]),
    ],
  ];
  const genBare = parseGeneration([bareMarkerFrame]);
  assert.equal(genBare.thinking, 'Bare marker thinking');
  assert.equal(genBare.text, 'Done');

  // No-marker preservation: quoted marker inside exact JSON is NOT extracted as thoughts
  const jsonWithMarker = '{"content": "<ctrl94>thought\\ninner\\n<ctrl95>"}';
  const genJson = parseGeneration([
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', [jsonWithMarker]]]])]],
  ]);
  assert.equal(genJson.thinking, undefined);
  assert.equal(genJson.text, jsonWithMarker);

  // Prose explaining markers is preserved byte-for-byte
  const proseExplaining = 'Here is how to use <ctrl94>thought and <ctrl95> markers.';
  const genProse = parseGeneration([
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', [proseExplaining]]]])]],
  ]);
  assert.equal(genProse.thinking, undefined);
  assert.equal(genProse.text, proseExplaining);

  // Cumulative snapshot: latest snapshot wins without duplicating earlier thoughts
  const cumulativeThoughts = [
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['<ctrl94>thought\nStep 1\n<ctrl95>\n']]]])]],
    [['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['<ctrl94>thought\nStep 1 and Step 2\n<ctrl95>\nFinal answer']]]])]],
  ];
  const genCumul = parseGeneration(cumulativeThoughts);
  assert.equal(genCumul.thinking, 'Step 1 and Step 2');
  assert.equal(genCumul.text, 'Final answer');

  // Unicode in thoughts and text
  const unicodeFrame = [
    [
      'wrb.fr',
      null,
      JSON.stringify([
        null,
        null,
        null,
        null,
        [['rc_1', ['<ctrl94>thought\n🤔 Suy nghĩ bằng Tiếng Việt và emoji 🎉\n<ctrl95>\nCâu trả lời hoàn tất.']]],
      ]),
    ],
  ];
  const genUnicode = parseGeneration([unicodeFrame]);
  assert.equal(genUnicode.thinking, '🤔 Suy nghĩ bằng Tiếng Việt và emoji 🎉');
  assert.equal(genUnicode.text, 'Câu trả lời hoàn tất.');

  // Empty thoughts does not emit thinking property
  const emptyThoughtsFrame = [
    ['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['<ctrl94>thought<ctrl95>Plain answer']]]])],
  ];
  const genEmptyThoughts = parseGeneration([emptyThoughtsFrame]);
  assert.equal(genEmptyThoughts.thinking, undefined);
  assert.equal(genEmptyThoughts.text, 'Plain answer');

  // Closed thoughts-only response returns empty answer text
  const thoughtsOnlyFrame = [
    ['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['<ctrl94>thought\nThinking only\n<ctrl95>']]]])],
  ];
  const genThoughtsOnly = parseGeneration([thoughtsOnlyFrame]);
  assert.equal(genThoughtsOnly.thinking, 'Thinking only');
  assert.equal(genThoughtsOnly.text, '');

  // Unclosed leading thought marker fails safely with protocol error
  const unclosedFrame = [
    ['wrb.fr', null, JSON.stringify([null, null, null, null, [['rc_1', ['<ctrl94>thought\nThinking cut off midway...']]]])],
  ];
  assert.throws(() => parseGeneration([unclosedFrame]), (err: any) => err instanceof GeminiWebError && err.code === 'protocol');
});
