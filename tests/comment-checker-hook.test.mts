// Ported from code-yeongyu/pi-comment-checker (MIT) — see NOTICE.md.
// Upstream tests use vitest; this repo uses node:test, so the assertions are
// translated 1:1 and the given/when/then cases are preserved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
	extractCommentCheckRequests,
	type CommentCheckerHookInput,
	type ToolResultLike,
	toHookInput,
} from '../extensions/comment-checker/core.ts';
import { createCommentCheckerToolResultHandler } from '../extensions/comment-checker/index.ts';
import { COMMENT_CHECKER_WIDGET_KEY, getCommentCheckerWidgetLines } from '../extensions/comment-checker/ui.ts';

const WIDGET_CALL = [COMMENT_CHECKER_WIDGET_KEY, undefined, { placement: 'aboveEditor' }];

function makeContext() {
  const widgetCalls: unknown[] = [];
  return {
    cwd: '/workspace',
    sessionManager: { getSessionId: () => 'session-1' },
    ui: {
      setWidget: (key: string, lines: string[] | undefined, options?: unknown) => {
        widgetCalls.push([key, lines, options]);
      },
    },
    widgetCalls,
  };
}

// --- index: tool_result handler -------------------------------------------

test('comment-checker: warning appends checker text and keeps the widget hidden', async () => {
  const calls: CommentCheckerHookInput[] = [];
  const handler = createCommentCheckerToolResultHandler({
    run: async (input) => {
      calls.push(input);
      return { status: 'warning', message: 'COMMENT DETECTED', binaryPath: '/bin/comment-checker', exitCode: 2 };
    },
  });
  const ctx = makeContext();

  const result = await handler(
    {
      toolName: 'write',
      input: { filePath: 'src/example.ts', content: '// explain value\nconst value = 1;\n' },
      content: [{ type: 'text', text: 'wrote src/example.ts' }],
      isError: false,
    },
    ctx,
  );

  assert.deepEqual(calls, [
    toHookInput(
      extractCommentCheckRequests({
        toolName: 'write',
        input: { filePath: 'src/example.ts', content: '// explain value\nconst value = 1;\n' },
      })[0]!,
      { sessionId: 'session-1', cwd: '/workspace' },
    ),
  ]);
  assert.deepEqual(result?.content, [
    { type: 'text', text: 'wrote src/example.ts' },
    { type: 'text', text: '\n\nCOMMENT DETECTED' },
  ]);
  assert.deepEqual(ctx.widgetCalls, [WIDGET_CALL]);
});

test('comment-checker: missing binary leaves tool output untouched', async () => {
  const handler = createCommentCheckerToolResultHandler({
    run: async () => ({ status: 'missing', message: 'missing' }),
  });
  const ctx = makeContext();
  const result = await handler(
    {
      toolName: 'write',
      input: { filePath: 'src/example.ts', content: 'const value = 1;\n' },
      content: [{ type: 'text', text: 'wrote src/example.ts' }],
      isError: false,
    },
    ctx,
  );
  assert.equal(result, undefined);
  assert.deepEqual(ctx.widgetCalls, [WIDGET_CALL]);
});

test('comment-checker: clean and error results leave tool output untouched', async () => {
  const event: ToolResultLike = {
    toolName: 'write',
    input: { filePath: 'src/example.ts', content: 'const value = 1;\n' },
    content: [{ type: 'text', text: 'wrote src/example.ts' }],
    isError: false,
  };

  for (const run of [
    async () => ({ status: 'pass' as const, message: '', binaryPath: '/bin/comment-checker', exitCode: 0 }),
    async () => ({ status: 'error' as const, message: 'checker crashed' }),
  ]) {
    const ctx = makeContext();
    const result = await createCommentCheckerToolResultHandler({ run })(event, ctx);
    assert.equal(result, undefined);
    assert.deepEqual(ctx.widgetCalls, [WIDGET_CALL]);
  }
});

test('comment-checker: non-edit tools are ignored without invoking the checker', async () => {
  let called = false;
  const handler = createCommentCheckerToolResultHandler({
    run: async () => {
      called = true;
      return { status: 'pass', message: '' };
    },
  });
  const result = await handler(
    { toolName: 'read', input: { path: 'a.ts' }, content: [], isError: false },
    makeContext(),
  );
  assert.equal(result, undefined);
  assert.equal(called, false);
});

test('comment-checker: widget stays hidden in every state', () => {
  assert.equal(COMMENT_CHECKER_WIDGET_KEY, 'pi-comment-checker');
  for (const state of [
    { status: 'loading' as const, checkedFiles: [], warnings: [] },
    { status: 'missing' as const, checkedFiles: [], warnings: [] },
    { status: 'clean' as const, checkedFiles: [], warnings: [] },
    { status: 'warning' as const, checkedFiles: ['a.ts'], warnings: [{ filePath: 'a.ts', message: 'x' }] },
    { status: 'error' as const, checkedFiles: [], warnings: [], errorMessage: 'boom' },
  ]) {
    assert.equal(getCommentCheckerWidgetLines(state), undefined);
  }
});
