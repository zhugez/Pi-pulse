// Integration tests for Gemini Web provider (Stage 3)
// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import {
	CookieCredentialStore,
} from '../extensions/gemini-web/auth.ts';
import geminiWebExtension, {
	PROVIDER_ID,
} from '../extensions/gemini-web/index.ts';
import {
	createSyntheticDiscoveryFetch,
	createTestCredential,
	sampleWebModel,
	withTempDir,
} from './helpers/gemini-web.ts';

test('gemini-web.import command: validates 0600 file, saves credential, refreshes catalog, and rejects bad args', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const commands = new Map<string, any>();
    let lastRegisteredModels: any[] = [];

    const fakePi: ExtensionAPI = {
      registerProvider: (_name: string, config: any) => {
        lastRegisteredModels = config.models;
      },
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: () => {},
    } as any;

    // Fake fetch for import discovery
    const fakeFetch = createSyntheticDiscoveryFetch([sampleWebModel]);

    await geminiWebExtension(fakePi, store, { fetch: fakeFetch });

    const importCmd = commands.get('gemini-web.import');
    assert.ok(importCmd);

    const notifications: Array<{ text: string; type?: string }> = [];
    const ctx: ExtensionCommandContext = {
      hasUI: true,
      ui: {
        notify: (text: string, type?: string) => {
          notifications.push({ text, type });
        },
      },
    } as any;

    // 1. Missing --auth-user
    await importCmd.handler('/tmp/cookies.txt', ctx);
    const err1 = notifications.pop()!;
    assert.equal(err1.type, 'error');
    assert.match(err1.text, /Usage: \/gemini-web\.import/);
    assert.doesNotMatch(err1.text, /\/tmp\/cookies\.txt/); // Does not echo path

    // 2. Valid import file
    const cookieFile = join(dir, 'source-cookies.txt');
    writeFileSync(
      cookieFile,
      '__Secure-1PSID=psid_imp; __Secure-1PSIDTS=psidts_imp\n',
      { mode: 0o600 },
    );
    chmodSync(cookieFile, 0o600);

    // 3. Reject secret cookie input literal directly in args
    await importCmd.handler('__Secure-1PSID=secret_cookie_val; --auth-user 0', ctx);
    const errSecret = notifications.pop()!;
    assert.equal(errSecret.type, 'error');
    assert.match(errSecret.text, /Do not pass cookies directly/);

    await importCmd.handler(`"${cookieFile}" --auth-user 1`, ctx);
    const succ = notifications.pop()!;
    assert.match(succ.text, /Imported Gemini Web session \(slot 1, 1 model\(s\) discovered\)/);
    assert.equal(lastRegisteredModels.length, 1);
    assert.equal(lastRegisteredModels[0].id, 'gemini-pro-web');
    assert.equal(lastRegisteredModels[0].name, 'Gemini Pro Web');

    // Verify persisted store
    const saved = await store.read();
    assert.ok(saved);
    assert.equal(saved.authUser, 1);
    assert.match(saved.cookieHeader, /psid_imp/);
    assert.equal(saved.models.length, 1);
  });
});

test('gemini-web.import command: creates missing nested provider subdirectory with 0700 permissions and succeeds', async () => {
  await withTempDir(async (dir) => {
    // Nested provider directory does not exist initially!
    const nestedDir = join(dir, 'sub1', 'gemini-web');
    const storePath = join(nestedDir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    const commands = new Map<string, any>();
    const fakePi: ExtensionAPI = {
      registerProvider: () => {},
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: () => {},
    } as any;

    const fakeFetch = createSyntheticDiscoveryFetch([sampleWebModel]);

    await geminiWebExtension(fakePi, store, { fetch: fakeFetch });

    const importCmd = commands.get('gemini-web.import');
    assert.ok(importCmd);

    const cookieFile = join(dir, 'source-cookies.txt');
    writeFileSync(
      cookieFile,
      '__Secure-1PSID=psid_first_install; __Secure-1PSIDTS=psidts_first_install\n',
      { mode: 0o600 },
    );
    chmodSync(cookieFile, 0o600);

    const notifications: Array<{ text: string; type?: string }> = [];
    const ctx: ExtensionCommandContext = {
      hasUI: true,
      ui: {
        notify: (text: string, type?: string) => {
          notifications.push({ text, type });
        },
      },
    } as any;

    await importCmd.handler(`"${cookieFile}" --auth-user 0`, ctx);
    const succ = notifications.pop()!;
    assert.match(succ.text, /Imported Gemini Web session/);

    // Verify parent directory was created with 0700
    const statDir = await import('node:fs/promises').then((fs) => fs.lstat(nestedDir));
    assert.equal(statDir.isDirectory(), true);
    assert.equal(statDir.mode & 0o777, 0o700);

    // Verify credential was saved with 0600
    const statFile = await import('node:fs/promises').then((fs) => fs.lstat(storePath));
    assert.equal(statFile.isFile(), true);
    assert.equal(statFile.mode & 0o777, 0o600);

    const saved = await store.read();
    assert.ok(saved);
    assert.equal(saved.authUser, 0);
    assert.match(saved.cookieHeader, /psid_first_install/);
  });
});

test('commands reject unexpected arguments and session_shutdown aborts commands and client', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const commands = new Map<string, any>();
    const listeners = new Map<string, any>();

    const fakePi: ExtensionAPI = {
      registerProvider: () => {},
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: (event: string, handler: any) => {
        listeners.set(event, handler);
      },
    } as any;

    await geminiWebExtension(fakePi, store);

    const notifications: Array<{ text: string; type?: string }> = [];
    const ctx: ExtensionCommandContext = {
      hasUI: true,
      ui: {
        notify: (text: string, type?: string) => {
          notifications.push({ text, type });
        },
      },
    } as any;

    // Reject unexpected args
    const refreshCmd = commands.get('gemini-web.refresh');
    await refreshCmd.handler('unexpected_arg', ctx);
    assert.equal(notifications.pop()!.type, 'error');

    const logoutCmd = commands.get('gemini-web.logout');
    await logoutCmd.handler('unexpected_arg', ctx);
    assert.equal(notifications.pop()!.type, 'error');

    const statusCmd = commands.get('gemini-web.status');
    await statusCmd.handler('unexpected_arg', ctx);
    assert.equal(notifications.pop()!.type, 'error');

    // session_shutdown is idempotent and cleans up
    const shutdown = listeners.get('session_shutdown');
    assert.ok(shutdown);
    await shutdown();
    await shutdown(); // Idempotent second call does not throw
  });
});

test('gemini-web.logout command: closes client, deletes credentials under lock, and clears models', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    await store.save(createTestCredential({
      revision: 'rev-logout',
    }));

    const commands = new Map<string, any>();
    let lastRegisteredModels: any[] = [sampleWebModel];
    let unregisterCalled = false;

    const fakePi: ExtensionAPI = {
      registerProvider: (_name: string, config: any) => {
        lastRegisteredModels = config.models;
      },
      unregisterProvider: (name: string) => {
        if (name === PROVIDER_ID) unregisterCalled = true;
      },
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: () => {},
    } as any;

    await geminiWebExtension(fakePi, store);

    const logoutCmd = commands.get('gemini-web.logout');
    assert.ok(logoutCmd);

    const notifications: string[] = [];
    const ctx: ExtensionCommandContext = {
      hasUI: true,
      ui: {
        notify: (text: string) => {
          notifications.push(text);
        },
      },
    } as any;

    await logoutCmd.handler('', ctx);
    assert.match(notifications.pop()!, /Logged out of Gemini Web/);
    assert.deepEqual(lastRegisteredModels, []);
    assert.equal(unregisterCalled, true);

    const remaining = await store.read();
    assert.equal(remaining, undefined);
  });
});
