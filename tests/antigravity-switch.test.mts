import assert from "node:assert/strict";
import fs, { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import test from 'node:test';
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { lockSync } from 'proper-lockfile';
import { Agent } from 'undici';
import {
	activateAccount,
	listAccounts,
	migrateLegacyAntigravityAuth,
	removeAccount,
} from '../extensions/antigravity/auth/accounts.ts';
import registerAntigravity from "../extensions/antigravity/index.ts";
import { profile, seedSelection } from './helpers/antigravity-switch.ts';

test('Antigravity startup leaves migration lock to the explicit command', (t) => {
  const { authPath: path } = profile(t);
  const legacy = { type: 'oauth', access: 'old-access', refresh: 'old-refresh', expires: 0 };
  const other = { type: 'api_key', key: 'other-key' };
  writeFileSync(path, JSON.stringify({ antigravity: legacy }), { mode: 0o600 });
  const unlock = lockSync(path, { stale: 30_000 });
  try {
    const olderThanDefaultStale = new Date(Date.now() - 12_000);
    utimesSync(`${path}.lock`, olderThanDefaultStale, olderThanDefaultStale);
    let registered = false;
    registerAntigravity({
      registerProvider() {
        registered = true;
      },
      registerCommand() {},
    } as unknown as ExtensionAPI);
    assert.equal(registered, true);
    assert.throws(migrateLegacyAntigravityAuth, { code: 'ELOCKED' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { antigravity: legacy });
    writeFileSync(path, '');
    assert.throws(migrateLegacyAntigravityAuth, { code: 'ELOCKED' });
    writeFileSync(path, JSON.stringify({ antigravity: legacy, other }));
  } finally {
    unlock();
  }
  assert.equal(migrateLegacyAntigravityAuth(), 'migrated');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { 'antigravity-pool': legacy, other });
  assert.equal(migrateLegacyAntigravityAuth(), 'absent');
  writeFileSync(path, '');
  assert.equal(migrateLegacyAntigravityAuth(), 'absent');
  assert.equal(readFileSync(path, 'utf8'), '');
  writeFileSync(path, '{');
  assert.throws(migrateLegacyAntigravityAuth, /unreadable Pi auth.json/);
  assert.equal(readFileSync(path, 'utf8'), '{');
});

test('account switch refreshes the model registry using the newly active credential', async (t) => {
  const { authPath, linkedPath: accountsPath } = profile(t);
  const base = {
    type: 'oauth',
    email: 'base@example.com',
    access: 'base-token',
    refresh: 'base-refresh',
    expires: Date.now() + 3600_000,
  };
  const authBefore = `\uFEFF${JSON.stringify({ 'antigravity-pool': base })}`;
  writeFileSync(authPath, authBefore);
  const accountsBefore = JSON.stringify({
    version: 1,
    rotate: true,
    activeAccountId: 'base',
    accounts: {
      base: { ...base, accountId: 'base', refresh: 'previous-refresh', addedAt: 1, lastUsedAt: 1 },
      ultra: {
        accountId: 'ultra',
        email: 'ultra@example.com',
        access: 'ultra-token',
        refresh: 'test-refresh',
        expires: Date.now() + 3600_000,
        addedAt: 2,
        lastUsedAt: 2,
      },
    },
  });
  writeFileSync(accountsPath, accountsBefore);
  const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
  registerAntigravity({
    registerProvider(id: string) {
      assert.equal(id, 'antigravity-pool');
    },
    registerCommand(name: string, command: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) { commands.set(name, command); },
  } as unknown as ExtensionAPI);
  let refreshed = false;
  const notices: string[] = [];
  const ctx = {
    hasUI: true,
    ui: { notify: (text: string) => notices.push(text) },
    modelRegistry: {
      refresh: async (options: { force?: boolean; providers?: string[] }) => {
        assert.equal(options.force, true);
        assert.deepEqual(options.providers, ['antigravity-pool']);
        const auth = JSON.parse(readFileSync(authPath, 'utf8'));
        assert.equal(auth['antigravity-pool'].access, 'ultra-token');
        assert.equal(auth.antigravity, undefined);
        refreshed = true;
        return { errors: new Map() };
      },
    },
  } as unknown as ExtensionCommandContext;
  const run = (args: string) => commands.get('antigravity.accounts')!.handler(args, ctx);
  const unlock = lockSync(authPath, { stale: 30_000 });
  try {
    for (const action of ['switch ultra', 'remove base']) {
      await run(action);
      assert.match(notices.at(-1)!, /already being held/);
      assert.equal(refreshed, false);
      assert.equal(readFileSync(authPath, 'utf8'), authBefore);
      assert.equal(readFileSync(accountsPath, 'utf8'), accountsBefore);
    }
  } finally {
    unlock();
  }

  await run('switch ultra');
  assert.equal(refreshed, true, "switch must refresh models, not only credentials");
  assert.match(notices.at(-1)!, /Active Antigravity account/);
  const selected = JSON.parse(readFileSync(accountsPath, 'utf8'));
  assert.equal(selected.accounts.base.refresh, 'base-refresh');
  assert.equal(selected.activeAccountId, 'ultra');
  assert.equal(selected.rotate, false);

  await run('remove ultra');
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), { 'antigravity-pool': base });
  await run('remove base');
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), {});
  assert.deepEqual(JSON.parse(readFileSync(accountsPath, 'utf8')).accounts, {});
});

test('removing the nonactive canonical owner needs no active OAuth refresh', async (t) => {
  const { authPath, linkedPath, store, a, b } = seedSelection(t, undefined, 0);
  const refresh = t.mock.method(Agent.prototype, 'dispatch', () => {
    throw new Error('Active OAuth credential is revoked');
  });
  writeFileSync(authPath, JSON.stringify({ 'antigravity-pool': b }));
  await removeAccount('b');
  assert.equal(refresh.mock.callCount(), 0);
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), { 'antigravity-pool': a });
  assert.deepEqual(
    listAccounts().map(({ accountId, active }) => ({ accountId, active })),
    [{ accountId: 'a', active: true }],
  );
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(linkedPath, 'utf8')).accounts), ['a']);
  assert.equal(JSON.parse(readFileSync(linkedPath, 'utf8')).accounts.a.lastUsedAt, store.accounts.a.lastUsedAt);
});

test('Antigravity selection accepts an empty auth file', async (t) => {
  const { authPath, b } = seedSelection(t);
  writeFileSync(authPath, '');
  await activateAccount('a');
  assert.equal(JSON.parse(readFileSync(authPath, 'utf8'))['antigravity-pool'].access, 'a-access');
  writeFileSync(authPath, '');
  await removeAccount('a');
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), { 'antigravity-pool': b });
  writeFileSync(authPath, '');
  await removeAccount('b');
  assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf8')), {});
});

test('Antigravity switch and removal publish neither file if second staging write fails', async (t) => {
  const { dir, authPath, linkedPath } = seedSelection(t);
  const auth = readFileSync(authPath, 'utf8');
  const linked = readFileSync(linkedPath, 'utf8');
  const write = fs.writeFileSync;
  let staged = 0;
  const injection = t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    if (basename(String(args[0])) === 'state.json' && ++staged === 2) {
      throw Object.assign(new Error('No space while staging'), { code: 'ENOSPC' });
    }
    return write(...args);
  });
  syncBuiltinESMExports();
  try {
    for (const action of [() => activateAccount('b'), () => removeAccount('a')]) {
      staged = 0;
      await assert.rejects(action, { code: 'ENOSPC' });
      assert.equal(readFileSync(authPath, 'utf8'), auth);
      assert.equal(readFileSync(linkedPath, 'utf8'), linked);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['antigravity-accounts.json', 'auth.json']);
    }
  } finally {
    injection.mock.restore();
    syncBuiltinESMExports();
  }
});
