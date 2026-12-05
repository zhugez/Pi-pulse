import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { lockSync } from 'proper-lockfile';
import { Agent, MockAgent } from 'undici';
import {
	acquireNextAccount,
	activateAccount,
	failoverToNextAccount,
	listAccountApiKeys,
	markAccountCooldown,
	refreshRememberedAccount,
	rememberAccount,
	removeAccount,
	setAccountRotation,
} from '../extensions/antigravity/auth/accounts.ts';
import { credentials, seedSelection } from './helpers/antigravity-switch.ts';

for (const scenario of [
  'logout during switch',
  'replacement changes during removal',
  'unrelated updates during switch',
  'unrelated updates during removal',
] as const) {
  test(`Antigravity selection: ${scenario}`, async (t) => {
    const { authPath, linkedPath, auth, store } = seedSelection(t, 0);
    const mock = new MockAgent();
    mock.disableNetConnect();
    t.after(() => mock.close());
    const oauth = mock.get('https://oauth2.googleapis.com');
    const other = { type: 'api_key', key: 'other-provider-key' };
    let externalAuth: object = auth;
    let externalStore: object = store;
    oauth.intercept({ path: '/token', method: 'POST' }).reply(() => {
      const unlock = lockSync(authPath, { stale: 30_000 });
      try {
        if (scenario === 'logout during switch') {
          externalAuth = {};
          writeFileSync(authPath, JSON.stringify(externalAuth));
        } else if (scenario === 'replacement changes during removal') {
          store.accounts.b.refresh = 'newer-refresh';
          writeFileSync(linkedPath, JSON.stringify(store));
        } else {
          externalAuth = { ...auth, other };
          externalStore = {
            ...store,
            accounts: {
              ...store.accounts,
              b: { ...store.accounts.b, cooldownUntil: 12345 },
              c: { ...credentials('c'), accountId: 'c', addedAt: 3, lastUsedAt: 0 },
            },
          };
          writeFileSync(authPath, JSON.stringify(externalAuth));
          writeFileSync(linkedPath, JSON.stringify(externalStore));
        }
      } finally {
        unlock();
      }
      return { statusCode: 200, data: { access_token: 'refreshed-access', expires_in: 3600 } };
    });
    t.mock.method(Agent.prototype, 'dispatch', oauth.dispatch.bind(oauth));
    const operation = scenario.endsWith('switch') ? activateAccount('b') : removeAccount('a');
    if (!scenario.startsWith('unrelated')) {
      await assert.rejects(operation, /selection changed/);
      assert.equal(readFileSync(authPath, 'utf8'), JSON.stringify(externalAuth));
      assert.equal(readFileSync(linkedPath, 'utf8'), JSON.stringify(externalStore));
    } else {
      await operation;
      const updatedAuth = JSON.parse(readFileSync(authPath, 'utf8'));
      const updatedStore = JSON.parse(readFileSync(linkedPath, 'utf8'));
      assert.deepEqual(updatedAuth.other, other);
      assert.equal(updatedAuth['antigravity-pool'].access, 'refreshed-access');
      assert.equal(updatedStore.activeAccountId, 'b');
      assert.equal(updatedStore.accounts.b.cooldownUntil, 12345);
      assert.equal(updatedStore.accounts.c.refresh, 'c-refresh');
    }
    mock.assertNoPendingInterceptors();
  });
}

function pauseOAuth(t: TestContext, expectedRefresh: string) {
  const mock = new MockAgent();
  mock.disableNetConnect();
  t.after(() => mock.close());
  const oauth = mock.get('https://oauth2.googleapis.com');
  oauth.intercept({ path: '/token', method: 'POST' }).reply(200, {
    access_token: 'paused-access',
    refresh_token: 'paused-refresh',
    expires_in: 3600,
  });
  let dispatched!: () => void;
  let resume!: () => void;
  let observedRefresh: string | null = null;
  const started = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  t.mock.method(
    Agent.prototype,
    'dispatch',
    (options: Parameters<Agent['dispatch']>[0], handler: Parameters<Agent['dispatch']>[1]) => {
      void (async () => {
        const chunks: Buffer[] = [];
        const body = options.body;
        if (typeof body === 'string' || body instanceof Uint8Array) chunks.push(Buffer.from(body));
        else if (body && Symbol.asyncIterator in body) {
          for await (const chunk of body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
        }
        const payload = Buffer.concat(chunks).toString();
        observedRefresh = new URLSearchParams(payload).get('refresh_token');
        dispatched();
        await paused;
        oauth.dispatch({ ...options, body: payload }, handler);
      })();
      return true;
    },
  );
  t.after(() => assert.equal(observedRefresh, expectedRefresh));
  return { started, resume };
}

test('Antigravity discovery discards a paused refresh after removal', { timeout: 5000 }, async (t) => {
  const { linkedPath } = seedSelection(t, 0);
  const { started, resume } = pauseOAuth(t, 'b-refresh');
  const pending = listAccountApiKeys();
  await started;
  try {
    await removeAccount('b');
    markAccountCooldown('a');
  } finally {
    resume();
  }
  assert.deepEqual(
    (await pending).map(({ token }) => token),
    ['a-access'],
  );
  const store = JSON.parse(readFileSync(linkedPath, 'utf8'));
  assert.deepEqual(Object.keys(store.accounts), ['a']);
  assert.ok(store.accounts.a.cooldownUntil > Date.now());
});

for (const pinned of [false, true]) {
  test(`Antigravity ${pinned ? 'pinned' : 'rotating'} refresh cannot undo a switch`, { timeout: 5000 }, async (t) => {
    const { authPath, linkedPath } = seedSelection(t, undefined, 0);
    setAccountRotation(!pinned);
    const { started, resume } = pauseOAuth(t, 'a-refresh');
    const pending = acquireNextAccount();
    await started;
    try {
      await activateAccount('b');
      markAccountCooldown('a');
    } finally {
      resume();
    }
    await pending;
    const store = JSON.parse(readFileSync(linkedPath, 'utf8'));
    assert.equal(store.activeAccountId, 'b');
    assert.equal(store.rotate, false);
    assert.equal(store.accounts.a.refresh, 'paused-refresh');
    assert.ok(store.accounts.a.cooldownUntil > Date.now());
    assert.equal(JSON.parse(readFileSync(authPath, 'utf8'))['antigravity-pool'].refresh, 'b-refresh');
  });
}

test('Antigravity failover discards a paused result after credentials change', { timeout: 5000 }, async (t) => {
  const { linkedPath } = seedSelection(t, 0);
  const { started, resume } = pauseOAuth(t, 'b-refresh');
  const pending = failoverToNextAccount(new Set(['a-access']));
  await started;
  try {
    rememberAccount({ ...credentials('b'), refresh: 'newer-refresh' });
    markAccountCooldown('a');
  } finally {
    resume();
  }
  assert.equal(await pending, undefined);
  const store = JSON.parse(readFileSync(linkedPath, 'utf8'));
  assert.equal(store.accounts.b.refresh, 'newer-refresh');
  assert.ok(store.accounts.a.cooldownUntil > Date.now());
});

test('Antigravity native refresh uses linked credentials and refuses a stale result', { timeout: 5000 }, async (t) => {
  const { authPath, linkedPath, a } = seedSelection(t, undefined, 0);
  rememberAccount({ ...a, refresh: 'linked-refresh' });
  const { started, resume } = pauseOAuth(t, 'linked-refresh');
  const unlock = lockSync(authPath, { stale: 30_000 });
  try {
    const pending = refreshRememberedAccount(a);
    await started;
    try {
      rememberAccount({ ...credentials('a'), refresh: 'latest-refresh' });
    } finally {
      resume();
    }
    await assert.rejects(pending, /linked credentials changed/);
  } finally {
    unlock();
  }
  assert.equal(JSON.parse(readFileSync(linkedPath, 'utf8')).accounts.a.refresh, 'latest-refresh');
});
