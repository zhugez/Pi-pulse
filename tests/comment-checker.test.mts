// Ported from code-yeongyu/pi-comment-checker (MIT) — see NOTICE.md.
// Upstream tests use vitest; this repo uses node:test, so the assertions are
// translated 1:1 and the given/when/then cases are preserved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
	extractCommentCheckRequests,
	isToolFailureOutput,
	type ToolResultLike,
	toHookInput,
} from '../extensions/comment-checker/core.ts';

// --- core: request extraction ---------------------------------------------

test('comment-checker: write result maps content to a Write hook input', () => {
  const requests = extractCommentCheckRequests({
    toolName: 'write',
    input: { filePath: 'src/example.ts', content: 'const value = 1;\n' },
    content: [{ type: 'text', text: 'wrote src/example.ts' }],
    isError: false,
  });
  assert.deepEqual(requests, [
    {
      sourceToolName: 'write',
      toolName: 'Write',
      filePath: 'src/example.ts',
      toolInput: { file_path: 'src/example.ts', content: 'const value = 1;\n' },
    },
  ]);
});

test('comment-checker: edit result maps old and new strings to an Edit hook input', () => {
  const requests = extractCommentCheckRequests({
    toolName: 'edit',
    input: { path: 'src/example.ts', old_string: 'const value = 1;', new_string: 'const value = 2;' },
    content: [{ type: 'text', text: 'edited src/example.ts' }],
    isError: false,
  });
  assert.deepEqual(requests, [
    {
      sourceToolName: 'edit',
      toolName: 'Edit',
      filePath: 'src/example.ts',
      toolInput: {
        file_path: 'src/example.ts',
        old_string: 'const value = 1;',
        new_string: 'const value = 2;',
      },
    },
  ]);
});

test('comment-checker: multiedit result maps camelCase and snake_case edits', () => {
  const requests = extractCommentCheckRequests({
    toolName: 'multiedit',
    input: {
      file_path: 'src/example.ts',
      edits: [
        { old_string: 'const a = 1;', new_string: 'const a = 2;' },
        { oldString: 'const b = 1;', newString: 'const b = 2;' },
      ],
    },
    content: [{ type: 'text', text: 'edited src/example.ts' }],
    isError: false,
  });
  assert.deepEqual(requests, [
    {
      sourceToolName: 'multiedit',
      toolName: 'MultiEdit',
      filePath: 'src/example.ts',
      toolInput: {
        file_path: 'src/example.ts',
        edits: [
          { old_string: 'const a = 1;', new_string: 'const a = 2;' },
          { old_string: 'const b = 1;', new_string: 'const b = 2;' },
        ],
      },
    },
  ]);
});

test('comment-checker: apply_patch text maps add and update hunks', () => {
  const patch = `*** Begin Patch
*** Add File: src/added.ts
+// explain value
+const value = 1;
*** Update File: src/old.ts
*** Move to: src/new.ts
@@
-const before = 1;
+// explain next value
+const after = 2;
*** Delete File: src/deleted.ts
*** End Patch`;
  const requests = extractCommentCheckRequests({
    toolName: 'apply_patch',
    input: { input: patch },
    content: [{ type: 'text', text: 'add: src/added.ts\nupdate: src/old.ts -> src/new.ts' }],
    isError: false,
  });
  assert.deepEqual(requests, [
    {
      sourceToolName: 'apply_patch',
      toolName: 'Write',
      filePath: 'src/added.ts',
      toolInput: { file_path: 'src/added.ts', content: '// explain value\nconst value = 1;\n' },
    },
    {
      sourceToolName: 'apply_patch',
      toolName: 'Edit',
      filePath: 'src/new.ts',
      toolInput: {
        file_path: 'src/new.ts',
        old_string: 'const before = 1;\n',
        new_string: '// explain next value\nconst after = 2;\n',
      },
    },
  ]);
});

test('comment-checker: apply_patch OMO metadata uses full before/after content', () => {
  const event: ToolResultLike = {
    toolName: 'apply_patch',
    input: { input: '*** Begin Patch\n*** End Patch' },
    details: {
      files: [
        { filePath: 'src/added.ts', before: '', after: '// explain value\nconst value = 1;\n', type: 'add' },
        {
          filePath: 'src/old.ts',
          movePath: 'src/new.ts',
          before: 'const before = 1;\n',
          after: '// explain next value\nconst after = 2;\n',
          type: 'update',
        },
        { filePath: 'src/deleted.ts', before: '// old comment\n', after: '', type: 'delete' },
      ],
    },
    content: [{ type: 'text', text: 'apply_patch ok' }],
    isError: false,
  };
  const requests = extractCommentCheckRequests(event);
  assert.deepEqual(requests, [
    {
      sourceToolName: 'apply_patch',
      toolName: 'Write',
      filePath: 'src/added.ts',
      toolInput: { file_path: 'src/added.ts', content: '// explain value\nconst value = 1;\n' },
    },
    {
      sourceToolName: 'apply_patch',
      toolName: 'Edit',
      filePath: 'src/new.ts',
      toolInput: {
        file_path: 'src/new.ts',
        old_string: 'const before = 1;\n',
        new_string: '// explain next value\nconst after = 2;\n',
      },
    },
  ]);
});

test('comment-checker: failed tool output yields no work', () => {
  const requests = extractCommentCheckRequests({
    toolName: 'write',
    input: { filePath: 'src/example.ts', content: 'const value = 1;\n' },
    content: [{ type: 'text', text: 'Error: failed to write' }],
    isError: false,
  });
  assert.deepEqual(requests, []);
  assert.equal(isToolFailureOutput('Could not apply patch'), true);
});

test('comment-checker: toHookInput carries session and cwd', () => {
  const [request] = extractCommentCheckRequests({
    toolName: 'write',
    input: { filePath: 'src/example.ts', content: 'const value = 1;\n' },
    content: [{ type: 'text', text: 'ok' }],
    isError: false,
  });
  assert.ok(request);
  assert.deepEqual(toHookInput(request, { sessionId: 'session-1', cwd: '/workspace' }), {
    session_id: 'session-1',
    tool_name: 'Write',
    transcript_path: '',
    cwd: '/workspace',
    hook_event_name: 'PostToolUse',
    tool_input: { file_path: 'src/example.ts', content: 'const value = 1;\n' },
  });
});
