import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('Advisor saves consecutive model switches through the Pi loader, even before a repaint', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-pulse-advisor-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = dir;
  const { discoverAndLoadExtensions } = await import('@earendil-works/pi-coding-agent');
  const path = fileURLToPath(new URL('../extensions/advisor/extensions/index.ts', import.meta.url));
  const { extensions, errors, runtime } = await discoverAndLoadExtensions([path], dir, dir);
  assert.deepEqual(errors, []);
  runtime.getActiveTools = () => [];
  const command = extensions[0].commands.get('advisor-models');
  const file = join(dir, 'advisor.json');
  const models = ['old', 'claude-opus-5-5'].map((id) => ({ provider: 'claude-cli', id }));
  writeFileSync(file, JSON.stringify({ advisor: 'claude-cli/old', advisorEffort: 'low', alwaysOn: false }));

  for (const [id, effort] of [['claude-opus-5-5', 'high'], ['old', 'low']]) {
    let menus = 0;
    await command.handler('', {
      cwd: dir,
      hasUI: true,
      modelRegistry: { getAvailable: () => models },
      ui: {
        notify: (message, level) => assert.notEqual(level, 'error', message),
        select: (title, choices) => {
          if (title !== 'Advisor models') return effort;
          return menus++ === 0 ? choices.find((row) => row.startsWith('Advisor')) : undefined;
        },
        custom: (create) => {
          let selected;
          const picker = create({ requestRender() {} }, {}, { matches: () => false }, (value) => { selected = value; });
          for (const char of id) picker.handleInput(char);
          picker.handleInput('\r');
          return selected;
        },
      },
    });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
      advisor: `claude-cli/${id}`,
      advisorEffort: effort,
      alwaysOn: false,
    });

    // Stop at model resolution so the test never contacts a provider.
    const ask = extensions[0].tools.get('ask_advisor').definition;
    const ctx = { cwd: dir, modelRegistry: { find: () => undefined } };
    await assert.rejects(ask.execute(id, {}, undefined, undefined, ctx), {
      message: `Advisor model not found: claude-cli/${id}`,
    });
  }
});

test('Traceveil command and skill load through Pi without an installed Traceveil binary', () => {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-pulse-traceveil-load-'));
  try {
    const extension = join(agentDir, 'traceveil.ts');
    cpSync(new URL('../extensions/traceveil/index.ts', import.meta.url), extension);
    const skill = fileURLToPath(new URL('../skills/traceveil/SKILL.md', import.meta.url));
    const result = spawnSync(
      process.env.PI_BIN ?? 'pi',
      ['--offline', '--mode', 'rpc', '--no-session', '-ne', '-e', extension, '--no-skills', '--skill', skill],
      {
        cwd: agentDir,
        env: {
          ...process.env,
          HOME: agentDir,
          USERPROFILE: agentDir,
          PI_CODING_AGENT_DIR: agentDir,
          PI_AGENT_DIR: agentDir,
          PI_OFFLINE: '1',
          TRACEVEIL_BIN: join(agentDir, 'missing-traceveil'),
        },
        input: '{"id":"startup","type":"get_commands"}\n',
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const response = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((item) => item.command === 'get_commands');
    assert.ok(response?.success, result.stderr);
    const names = response.data.commands.map((command) => command.name);
    assert.ok(names.includes('traceveil'));
    assert.ok(names.includes('skill:traceveil'));
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test('Invar loads through Pi without local SDK dependencies or an installed Invar binary', () => {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-pulse-invar-load-'));
  try {
    const extension = join(agentDir, 'extensions', 'invar', 'index.ts');
    mkdirSync(join(agentDir, 'extensions', 'invar'), { recursive: true });
    cpSync(new URL('../extensions/invar/index.ts', import.meta.url), extension);
    cpSync(new URL('../extensions/shared', import.meta.url), join(agentDir, 'extensions', 'shared'), {
      recursive: true,
    });
    const result = spawnSync(
      process.env.PI_BIN ?? 'pi',
      ['--offline', '--mode', 'rpc', '--no-session', '-ne', '-e', extension],
      {
        cwd: agentDir,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: agentDir,
          PI_AGENT_DIR: agentDir,
          PI_OFFLINE: '1',
          INVAR_BIN: join(agentDir, 'missing-invar'),
        },
        input: '{"id":"startup","type":"get_commands"}\n',
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Failed to load extension|Cannot find module/);
    assert.match(result.stdout, /"name":"invar"/);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test('Invar setup offer does not block RPC startup', () => {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-pulse-invar-rpc-'));
  try {
    const project = join(agentDir, 'project');
    mkdirSync(project);
    const binary = join(agentDir, 'invar-bin');
    writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ defaultProjectTrust: 'always' }));
    const extension = join(agentDir, 'extensions', 'invar', 'index.ts');
    mkdirSync(join(agentDir, 'extensions', 'invar'), { recursive: true });
    cpSync(new URL('../extensions/invar/index.ts', import.meta.url), extension);
    cpSync(new URL('../extensions/shared', import.meta.url), join(agentDir, 'extensions', 'shared'), {
      recursive: true,
    });
    const result = spawnSync(
      process.env.PI_BIN ?? 'pi',
      ['--offline', '--mode', 'rpc', '--no-session', '-ne', '-e', extension, '--no-skills'],
      {
        cwd: project,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: agentDir,
          PI_AGENT_DIR: agentDir,
          PI_OFFLINE: '1',
          INVAR_BIN: binary,
          PI_INVAR_AUTO_SETUP: '',
        },
        input: '{"id":"startup","type":"get_commands"}\n',
        encoding: 'utf8',
        timeout: 15_000,
      },
    );
    // Pi reads RPC stdin only after session_start handlers finish; an awaited dialog there never gets its answer.
    assert.ifError(result.error);
    assert.match(result.stdout, /"method":"confirm"[^\n]*Enable Invar/);
    assert.match(result.stdout, /"id":"startup","type":"response","command":"get_commands","success":true/);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test('Antigravity Pool respects native logout and migrates only on command', () => {
  const home = mkdtempSync(join(tmpdir(), 'pi-pulse-antigravity-upgrade-'));
  try {
    const dir = join(home, 'pi-profile');
    mkdirSync(dir);
    const path = join(dir, 'auth.json');
    const legacy = { type: 'oauth', access: 'old-access', refresh: 'old-refresh', expires: Date.now() + 3600_000 };
    const fresh = { ...legacy, access: 'new-access' };
    const other = { type: 'api_key', key: 'unrelated-key' };
    const writeAuth = (auth, prefix = '') => writeFileSync(path, prefix + JSON.stringify(auth), { mode: 0o600 });
    const readAuth = () => JSON.parse(readFileSync(path, 'utf8'));
    const extension = fileURLToPath(new URL('../extensions/antigravity/index.ts', import.meta.url));
    const runPi = (args, input) => {
      const result = spawnSync(process.env.PI_BIN ?? 'pi', args, {
        cwd: home,
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          PI_CODING_AGENT_DIR: '~/pi-profile',
          PI_AGENT_DIR: dir,
          PI_OFFLINE: '1',
        },
        input,
        encoding: 'utf8',
        timeout: 20_000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      return result;
    };

    const listModels = () => runPi(['--offline', '-ne', '-e', extension, '--list-models', 'antigravity-pool']);
    const migrate = () => {
      const result = runPi(
        ['--offline', '-ne', '-e', extension, '--mode', 'rpc', '--no-session'],
        '{"id":"migration","type":"prompt","message":"/antigravity.migrate"}\n',
      );
      return result.stdout + result.stderr;
    };

    writeAuth({ antigravity: legacy, 'antigravity-pool': fresh, other });
    runPi(['auth', 'logout', 'antigravity-pool']);
    assert.doesNotMatch(listModels().stdout, /^antigravity-pool\s/m);
    assert.deepEqual(readAuth(), { antigravity: legacy, other });

    writeAuth({ antigravity: legacy, 'antigravity-pool': fresh, other });
    const beforeCollision = readFileSync(path, 'utf8');
    assert.match(migrate(), /Both Antigravity credential entries exist/);
    assert.equal(readFileSync(path, 'utf8'), beforeCollision);

    const accountsPath = join(dir, 'antigravity-accounts.json');
    const linked = JSON.stringify({
      version: 1,
      activeAccountId: 'linked',
      accounts: { linked: { refresh: 'linked-refresh' } },
    });
    writeFileSync(accountsPath, linked, { mode: 0o600 });
    writeAuth({ antigravity: legacy, other }, '\uFEFF');
    assert.match(migrate(), /Moved the legacy OAuth login to antigravity-pool/);
    assert.deepEqual(readAuth(), { 'antigravity-pool': legacy, other });
    assert.equal(readFileSync(accountsPath, 'utf8'), linked);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.match(listModels().stdout, /^antigravity-pool\s/m);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Codex Pool loads through the installed Pi CLI without local SDK dependencies', () => {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-pulse-startup-'));
  try {
    const extensionDir = join(agentDir, 'codex-pool');
    cpSync(new URL('../extensions/codex-pool/', import.meta.url), extensionDir, { recursive: true });
    const extension = join(extensionDir, 'index.ts');
    const result = spawnSync(process.env.PI_BIN ?? 'pi', ['--mode', 'rpc', '--no-session', '-ne', '-e', extension], {
      cwd: agentDir,
      env: { ...process.env, PI_AGENT_DIR: agentDir, PI_OFFLINE: '1' },
      input: '{"id":"startup","type":"get_commands"}\n',
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Failed to load extension|Cannot find module/);
    assert.match(result.stdout, /codex-pool\.accounts/);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test('btw loads through Pi and registers its commands', () => {
  const agentDir = mkdtempSync(join(tmpdir(), 'pi-pulse-btw-load-'));
  try {
    const dir = join(agentDir, 'btw');
    cpSync(new URL('../extensions/btw', import.meta.url), dir, { recursive: true });
    const result = spawnSync(
      process.env.PI_BIN ?? 'pi',
      ['--offline', '--mode', 'rpc', '--no-session', '-ne', '-e', join(dir, 'index.ts')],
      {
        cwd: agentDir,
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_AGENT_DIR: agentDir, PI_OFFLINE: '1' },
        input: '{"id":"startup","type":"get_commands"}\n',
        encoding: 'utf8',
        timeout: 20_000,
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const response = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((item) => item.command === 'get_commands');
    assert.ok(response?.success, result.stderr);
    const names = response.data.commands.map((command) => command.name);
    for (const name of ['btw', 'btw:stop', 'btw:clear', 'btw:inject']) assert.ok(names.includes(name), name);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});
