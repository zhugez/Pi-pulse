import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { harness } from './helpers/traceveil.ts';

for (const field of ['binary', 'file', 'leaf'] as const) {
  test(`Traceveil rejects control-bearing ${field} before progress or execution`, async () => {
    const previousEnv = process.env;
    // Native environment values truncate NUL; preserve synthetic validation inputs.
    process.env = { ...previousEnv };
    try {
      for (const control of [
        '\u0000',
        '\t',
        '\n',
        '\r',
        '\u001b]0;untrusted\u0007',
        '\u007f',
        '\u0085',
        '\u009b',
        '\u009d',
      ]) {
        for (const mode of field === 'binary' ? ['', 'demo', 'doctor'] : ['']) {
          const h = harness();
          const rejected = field === 'leaf' ? `leaf${control}untrusted` : `/untrusted${control}/traceveil`;
          process.env.TRACEVEIL_BIN = field === 'binary' ? rejected : '/tools/traceveil';
          assert.equal(process.env.TRACEVEIL_BIN, field === 'binary' ? rejected : '/tools/traceveil');
          if (field === 'file') h.state.file = rejected;
          if (field === 'leaf') h.state.leaf = rejected;
          await h.run(mode);
          assert.equal(h.calls.length, 0);
          assert.deepEqual(h.progressTitles, []);
          assert.deepEqual(h.reports, []);
          assert.equal(h.events.size, 0);
          assert.deepEqual(h.notices, [
            ['Traceveil paths and leaf IDs must not contain control characters.', 'warning'],
          ]);
          assert.equal(h.notices.flat().join(' ').includes(rejected), false);
        }
      }
    } finally {
      process.env = previousEnv;
    }
  });
}

test('Traceveil withholds a completed inspection command containing controls', async () => {
  const h = harness(async () => ({
    stdout:
      "Inspection template (join wrapped lines):\n  traceveil inspect '@scope:f001' SESSION --agent pi\t--rule-threshold READ001=4",
    stderr: '',
  }));
  await h.run();
  assert.equal(h.reports.length, 1);
  assert.match(h.reports[0][1], /Inspection command withheld because it contains control characters/);
  assert.doesNotMatch(h.reports[0][1], /traceveil inspect|\t/);
});

test(
  'Traceveil emits a runnable inspection command preserving source, leaf and policy',
  { skip: process.platform === 'win32' },
  async () => {
    const directory = mkdtempSync(join(process.cwd(), '.traceveil-command-'));
    const previousBinary = process.env.TRACEVEIL_BIN;
    try {
      const binary = join(directory, "traceveil 日本語\u200d 'literal;tool");
      writeFileSync(binary, '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n', {
        mode: 0o755,
      });
      process.env.TRACEVEIL_BIN = binary;
      const h = harness(async () => ({
        stdout: `Inspection template (join wrapped lines):\n  traceveil inspect '@scope:f001' SESSION --agent pi\n    --rule-threshold READ001=4\n  Replace SESSION with the exact file, or --stdin with the same bytes.\n  Repeat --leaf ID if one was selected. Policy above is pinned.`,
        stderr: '',
      }));
      h.state.file = join(directory, "session tiếng Việt\u200c 'quote;literal.jsonl");
      h.state.leaf = "leaf 日本語\u200d 'literal;tip";
      await h.run();
      assert.equal(h.calls[0][0], binary);
      assert.deepEqual(h.calls[0][1], [
        'analyze',
        '--color',
        'never',
        '--agent',
        'pi',
        '--leaf',
        h.state.leaf,
        '--',
        h.state.file,
      ]);
      assert.equal(h.progressTitles.length, 1);
      assert.deepEqual(h.notices, []);
      const report = h.reports[0][1];
      assert.match(report, /Inspection command \(join wrapped lines\):/);
      const command = report.split('\n').slice(1).join(' ').trim();
      assert.ok(command.includes(' inspect '));
      assert.doesNotMatch(command, /\p{Cc}/u);
      const result = await promisify(execFile)('/bin/sh', ['-c', command]);
      assert.deepEqual(JSON.parse(result.stdout), [
        'inspect',
        '@scope:f001',
        h.state.file,
        '--agent',
        'pi',
        '--leaf',
        h.state.leaf,
        '--rule-threshold',
        'READ001=4',
      ]);
      assert.doesNotMatch(report, /SESSION|Repeat --leaf/);
    } finally {
      if (previousBinary === undefined) delete process.env.TRACEVEIL_BIN;
      else process.env.TRACEVEIL_BIN = previousBinary;
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
