// /home/dev/pi-pulse/tests/ponytail.test.mts
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import registerPonytail, { buildGateSnapshot } from '../extensions/ponytail/index.js';

test('ponytail: registers /pnt-opt alias alongside upstream ponytail commands', async () => {
  const commands = new Map<string, any>();
  const sentMessages: Array<{ text: string; options: any }> = [];

  const fakePi: any = {
    registerCommand: (name: string, def: any) => commands.set(name, def),
    on: () => {},
    appendEntry: () => {},
    sendUserMessage: (text: string, options?: any) => {
      sentMessages.push({ text, options });
    },
  };

  registerPonytail(fakePi);

  assert.ok(commands.has('ponytail'));
  assert.ok(commands.has('ponytail-audit'));
  assert.ok(commands.has('pnt-opt'));

  await commands.get('pnt-opt').handler('', { isIdle: () => true });
  await commands.get('pnt-opt').handler('extensions/', { isIdle: () => false, ui: { notify() {} } });

  assert.deepEqual(sentMessages, [
    { text: '/skill:ponytail-audit', options: { expandPromptTemplates: true } },
    {
      text: '/skill:ponytail-audit extensions/',
      options: { deliverAs: 'followUp', expandPromptTemplates: true },
    },
  ]);
});

// --- gate snapshot: the audit starts from crapper numbers, not from opinion ---

const FAKE_TABLE = `CRAP Report
===========

Function        Namespace    CC    Cov%     CRAP
------------------------------------------------------
worst           demo.core    14   N/A       N/A
second          demo.core    11   N/A       N/A
third           demo.core     9   N/A       N/A
fourth          demo.core     8   N/A       N/A
fifth           demo.core     7   N/A       N/A
sixth           demo.core     6   N/A       N/A
`;

async function withFakeCrapper(run: (binary: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'pi-pulse-pnt-'));
  const saved = process.env.PI_CRAPPER;
  try {
    const binary = join(dir, 'crapper');
    await writeFile(binary, `#!/usr/bin/env bash\ncat <<'REPORT'\n${FAKE_TABLE}REPORT\n`, 'utf8');
    await chmod(binary, 0o755);
    process.env.PI_CRAPPER = binary;
    await run(binary);
  } finally {
    if (saved === undefined) delete process.env.PI_CRAPPER;
    else process.env.PI_CRAPPER = saved;
    await rm(dir, { recursive: true, force: true });
  }
}

test('ponytail: the snapshot is skipped without a working directory', async () => {
  assert.equal(await buildGateSnapshot(undefined, ''), undefined);
});

test('ponytail: the snapshot is skipped when crapper is not installed', async () => {
  const saved = process.env.PI_CRAPPER;
  const savedPath = process.env.PATH;
  try {
    process.env.PI_CRAPPER = '/nonexistent/crapper';
    process.env.PATH = '/nonexistent';
    assert.equal(await buildGateSnapshot('/tmp', ''), undefined);
  } finally {
    if (saved === undefined) delete process.env.PI_CRAPPER;
    else process.env.PI_CRAPPER = saved;
    process.env.PATH = savedPath;
  }
});

test('ponytail: the snapshot lists the worst functions and caps the tail', async () => {
  await withFakeCrapper(async () => {
    const snapshot = await buildGateSnapshot('/tmp', '');
    assert.ok(snapshot);
    assert.match(snapshot, /not a path/);
    assert.match(snapshot, /6 functions, worst first/);
    assert.match(snapshot, /CC=14 worst \(demo\.core\)/);
    assert.match(snapshot, /… 1 more/);
    assert.doesNotMatch(snapshot, /sixth/);
  });
});

test('ponytail: /pnt-opt hands the snapshot to the audit and keeps the path arg first', async () => {
  await withFakeCrapper(async () => {
    const commands = new Map<string, any>();
    const sent: string[] = [];
    registerPonytail({
      registerCommand: (name: string, def: any) => commands.set(name, def),
      on: () => {},
      appendEntry: () => {},
      sendUserMessage: (text: string) => sent.push(text),
    } as any);

    await commands.get('pnt-opt').handler('extensions/', { isIdle: () => true, cwd: '/tmp', ui: { notify() {} } });

    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /^\/skill:ponytail-audit extensions\/\n\n## Gate snapshot/);
    assert.match(sent[0]!, /CC=14 worst/);
  });
});

// --- /razor: audit, then be-delusional, in one message ---

test('ponytail: /razor sends one message; a path gets the snapshot, a task skips crapper', async () => {
  await withFakeCrapper(async () => {
    const commands = new Map<string, any>();
    const sent: string[] = [];
    const notices: string[] = [];
    let skills = [{ name: 'skill:be-delusional', sourceInfo: { path: 'skills/be-delusional/SKILL.md' } }];
    registerPonytail({
      registerCommand: (name: string, def: any) => commands.set(name, def),
      on: () => {},
      appendEntry: () => {},
      getCommands: () => skills,
      sendUserMessage: (text: string) => sent.push(text),
    } as any);
    const ctx = { isIdle: () => true, cwd: process.cwd(), ui: { notify: (text: string) => notices.push(text) } };

    await commands.get('razor').handler('extensions/', ctx);

    assert.equal(sent.length, 1);
    assert.match(sent[0]!, /^\/skill:ponytail-audit extensions\/\n\n## Gate snapshot[^]*\n\n## Razor/);
    assert.match(sent[0]!, /cut what the audit found in extensions\/\./);
    assert.match(sent[0]!, /<skill name="be-delusional" location="skills\/be-delusional\/SKILL\.md">\n# Be delusional/);
    assert.match(sent[0]!, /The hard invariant[^]*<\/skill>$/);
    assert.doesNotMatch(sent[0]!, /^name: be-delusional/m);
    assert.match(notices[0]!, /crapper is measuring complexity/);

    // Free text is a task. Handing it to crapper scanned the whole cwd and blocked the command,
    // so the agent gets the crapper command and runs it on the code it finds.
    await commands.get('razor').handler('giúp t xử lý lyngocvu.tech', ctx);

    assert.equal(sent.length, 2);
    assert.match(sent[1]!, /^\/skill:ponytail-audit ## Razor[^]*\nThe user's task: giúp t xử lý lyngocvu\.tech\n/);
    assert.match(sent[1]!, /<skill name="be-delusional"/);
    assert.doesNotMatch(sent[1]!, /## Gate snapshot/);
    assert.match(sent[1]!, /\nThen run `\S+crapper --no-coverage <path of that code>` with a 120 s timeout\.\n/);
    assert.equal(notices.length, 1);

    skills = [];
    await commands.get('razor').handler('', ctx);

    assert.equal(sent.length, 2);
    assert.match(notices[1]!, /be-delusional skill/);
  });
});
