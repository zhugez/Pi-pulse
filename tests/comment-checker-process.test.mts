// Ported from code-yeongyu/pi-comment-checker (MIT) — see NOTICE.md.
// Upstream tests use vitest; this repo uses node:test, so the assertions are
// translated 1:1 and the given/when/then cases are preserved.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PROCESS_OUTPUT_BYTES,
  PROCESS_TIMEOUT_MS,
  type ProcessExecutor,
  runCommentChecker,
  spawnProcess,
} from '../extensions/comment-checker/cli.ts';
import {
	type CommentCheckerHookInput,
} from '../extensions/comment-checker/core.ts';

function makeHookInput(): CommentCheckerHookInput {
  return {
    session_id: 'session-1',
    tool_name: 'Write',
    transcript_path: '',
    cwd: '/workspace',
    hook_event_name: 'PostToolUse',
    tool_input: { file_path: 'src/example.ts', content: 'const value = 1;\n' },
  };
}

// --- cli: process boundary ------------------------------------------------

test('comment-checker: exit zero returns pass and sends hook JSON on stdin', async () => {
  const input = makeHookInput();
  const calls: Array<{ command: string; args: string[]; stdin: string }> = [];
  const executor: ProcessExecutor = async (command, args, stdin) => {
    calls.push({ command, args, stdin });
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  const result = await runCommentChecker(input, { binaryPath: '/bin/comment-checker', executor });

  assert.deepEqual(result, {
    status: 'pass',
    message: '',
    binaryPath: '/bin/comment-checker',
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
  assert.deepEqual(calls, [{ command: '/bin/comment-checker', args: ['check'], stdin: JSON.stringify(input) }]);
});

test('comment-checker: exit two returns a warning with the stderr message', async () => {
  const executor: ProcessExecutor = async () => ({ exitCode: 2, stdout: '', stderr: 'COMMENT DETECTED' });
  const result = await runCommentChecker(makeHookInput(), { binaryPath: '/bin/comment-checker', executor });
  assert.equal(result.status, 'warning');
  assert.equal(result.message, 'COMMENT DETECTED');
});

test('comment-checker: custom prompt forwards the --prompt flag', async () => {
  const calls: string[][] = [];
  const executor: ProcessExecutor = async (_command, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  await runCommentChecker(makeHookInput(), {
    binaryPath: '/bin/comment-checker',
    customPrompt: 'Fix this {{comments}}',
    executor,
  });
  assert.deepEqual(calls, [['check', '--prompt', 'Fix this {{comments}}']]);
});

test('comment-checker: missing binary short-circuits without spawning', async () => {
  let called = false;
  const executor: ProcessExecutor = async () => {
    called = true;
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  const result = await runCommentChecker(makeHookInput(), { resolveBinary: () => undefined, executor });
  assert.equal(result.status, 'missing');
  assert.equal(called, false);
});

test('comment-checker: process output is capped and the cap is reported', async () => {
  const maxOutputBytes = 16;
  assert.ok(MAX_PROCESS_OUTPUT_BYTES > maxOutputBytes);
  const result = await spawnProcess(
    process.execPath,
    ['-e', "process.stderr.write('x'.repeat(40)); process.exit(2);"],
    '',
    maxOutputBytes,
  );
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, `${'x'.repeat(maxOutputBytes)}\n[stderr truncated after ${maxOutputBytes} bytes]`);
});

test('comment-checker: a multibyte character split by the cap is dropped, not mangled', async () => {
  const result = await spawnProcess(process.execPath, ['-e', "process.stderr.write('🙂'); process.exit(2);"], '', 1);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, '\n[stderr truncated after 1 bytes]');
});

test('comment-checker: a hanging process is killed and reported as a timeout', async () => {
  const processTimeoutMs = 50;
  assert.ok(PROCESS_TIMEOUT_MS > processTimeoutMs);
  const result = await spawnProcess(
    process.execPath,
    ['-e', "process.stderr.write('started'); setTimeout(() => {}, 10_000);"],
    '',
    1024,
    processTimeoutMs,
  );
  assert.equal(result.exitCode, null);
  assert.equal(result.stderr, `comment-checker process timed out after ${processTimeoutMs} ms`);
});
