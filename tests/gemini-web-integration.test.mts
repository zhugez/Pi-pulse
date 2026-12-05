// Integration tests for Gemini Web provider (Stage 3)
// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import {
	CookieCredentialStore,
} from '../extensions/gemini-web/auth.ts';
import geminiWebExtension, {
  toPiModel,
  PROVIDER_ID,
  GEMINI_WEB_API,
} from '../extensions/gemini-web/index.ts';
import {
	createTestCredential,
	sampleWebModel,
	withTempDir,
} from './helpers/gemini-web.ts';

test('toPiModel: maps discovered WebModel to Pi Model with planning limits and unmeasured usage placeholders', () => {
  const piModel = toPiModel(sampleWebModel);
  assert.equal(piModel.id, 'gemini-pro-web');
  assert.equal(piModel.name, 'Gemini Pro Web');
  assert.equal(piModel.api, GEMINI_WEB_API);
  assert.equal(piModel.provider, PROVIDER_ID);
  assert.equal(piModel.baseUrl, 'https://gemini.google.com');
  assert.equal(piModel.reasoning, true);
  assert.deepEqual(getSupportedThinkingLevels(piModel), ['low', 'medium', 'high']);
  assert.deepEqual(piModel.input, ['text']);
  assert.equal(piModel.contextWindow, 32768);
  assert.equal(piModel.maxTokens, 8192);
  assert.deepEqual(piModel.cost, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
});

test('geminiWebExtension: registers provider with empty models when unconfigured, zero network calls', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    let registeredProvider: any;
    const commands = new Map<string, any>();
    const listeners = new Map<string, any>();

    let networkCalled = false;
    const fakeFetch = (async () => {
      networkCalled = true;
      throw new Error('Network must not be called during startup');
    }) as any;

    const fakePi: ExtensionAPI = {
      registerProvider: (name: string, config: any) => {
        registeredProvider = { name, ...config };
      },
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: (event: string, handler: any) => {
        listeners.set(event, handler);
      },
    } as any;

    await geminiWebExtension(fakePi, store, { fetch: fakeFetch });

    assert.equal(networkCalled, false);
    assert.ok(registeredProvider);
    assert.equal(registeredProvider.name, 'Gemini Web (cookie session; buffered)');
    assert.equal(registeredProvider.apiKey, undefined);
    assert.deepEqual(registeredProvider.models, []);
    assert.ok(commands.has('gemini-web.import'));
    assert.ok(commands.has('gemini-web.refresh'));
    assert.ok(commands.has('gemini-web.logout'));
    assert.ok(commands.has('gemini-web.status'));
    assert.ok(listeners.has('session_shutdown'));
  });
});

test('geminiWebExtension: registers provider with cached models when credentials exist, zero network calls', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const initialCred = createTestCredential({
      revision: 'rev-init',
      catalogCheckedAt: Date.now(),
    });
    await store.save(initialCred);

    let registeredProvider: any;
    let networkCalled = false;
    const fakeFetch = (async () => {
      networkCalled = true;
      throw new Error('Network must not be called during startup');
    }) as any;

    const fakePi: ExtensionAPI = {
      registerProvider: (name: string, config: any) => {
        registeredProvider = { name, ...config };
      },
      registerCommand: () => {},
      on: () => {},
    } as any;

    await geminiWebExtension(fakePi, store, { fetch: fakeFetch });

    assert.equal(networkCalled, false);
    assert.ok(registeredProvider);
    assert.equal(registeredProvider.apiKey, 'gemini-web-cookie-session');
    assert.equal(registeredProvider.models.length, 1);
    assert.equal(registeredProvider.models[0].id, 'gemini-pro-web');
    assert.equal(registeredProvider.models[0].name, 'Gemini Pro Web');
  });
});

test('gemini-web.status command: discloses buffered/unmeasured limitations without leaking secrets', async () => {
  await withTempDir(async (dir) => {
    const store = new CookieCredentialStore(join(dir, 'credentials.json'));
    const commands = new Map<string, any>();
    const fakePi: ExtensionAPI = {
      registerProvider: () => {},
      registerCommand: (name: string, def: any) => {
        commands.set(name, def);
      },
      on: () => {},
    } as any;

    await geminiWebExtension(fakePi, store);

    const statusCmd = commands.get('gemini-web.status');
    assert.ok(statusCmd);

    const notifications: string[] = [];
    const ctx: ExtensionCommandContext = {
      hasUI: true,
      ui: {
        notify: (text: string) => {
          notifications.push(text);
        },
      },
    } as any;

    // 1. Unconfigured status
    await statusCmd.handler('', ctx);
    const unconfigured = notifications.pop()!;
    assert.match(unconfigured, /Not configured/);
    assert.match(unconfigured, /Buffered Web responses/);
    assert.match(unconfigured, /Prompt-based bridge/);
    assert.match(unconfigured, /Reasoning: Adjustable via \/thinking/);
    assert.match(unconfigured, /Unmeasured/);
    assert.match(unconfigured, /planning limits/i);

    // 2. Configured status
    await store.save(createTestCredential({
      revision: 'rev-status',
      cookieHeader: '__Secure-1PSID=SECRET123; __Secure-1PSIDTS=SECRET456',
      authUser: 2,
      catalogCheckedAt: Date.now(),
    }));

    await statusCmd.handler('', ctx);
    const configured = notifications.pop()!;
    assert.match(configured, /Google auth-user slot: 2/);
    assert.match(configured, /1 model\(s\) discovered/);
    assert.match(configured, /Reasoning: Adjustable via \/thinking/);
    assert.doesNotMatch(configured, /SECRET123/);
    assert.doesNotMatch(configured, /SECRET456/);
    assert.match(configured, /Unmeasured/);
  });
});
