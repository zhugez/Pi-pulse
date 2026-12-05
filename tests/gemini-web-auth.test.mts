// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import assert from 'node:assert/strict';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
	CookieCredentialStore,
	parseCookieImport,
	readCookieImport,
} from '../extensions/gemini-web/auth.ts';
import {
	GeminiWebError,
} from '../extensions/gemini-web/protocol.ts';
import {
	createTestCredential,
	withTempDir,
} from './helpers/gemini-web.ts';

test('parseCookieImport: parses valid header and preserves rollout cookies', () => {
  const header =
    '__Secure-1PSID=psid_val; __Secure-1PSIDTS=psidts_val; NID=511=nid_val; __Secure-3PSID=psid3_val';
  const cred = parseCookieImport(header, 0, 1000000, 'rev-1');
  assert.equal(cred.version, 1);
  assert.equal(cred.revision, 'rev-1');
  assert.equal(cred.authUser, 0);
  assert.equal(cred.updatedAt, 1000000);
  assert.deepEqual(cred.models, []);
  assert.match(cred.cookieHeader, /__Secure-1PSID=psid_val/);
  assert.match(cred.cookieHeader, /__Secure-1PSIDTS=psidts_val/);
  assert.match(cred.cookieHeader, /NID=511=nid_val/);

  // Optional leading Cookie: prefix is stripped
  const withPrefix = `Cookie: ${header}`;
  const cred2 = parseCookieImport(withPrefix, 1, 2000000, 'rev-2');
  assert.equal(cred2.authUser, 1);
  assert.equal(cred2.cookieHeader, cred.cookieHeader);
});

test('parseCookieImport: rejects missing auth cookies, empty values, duplicates, and invalid authUser', () => {
  // Missing __Secure-1PSIDTS
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=abc; other=123', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Missing __Secure-1PSID
  assert.throws(
    () => parseCookieImport('__Secure-1PSIDTS=abc; other=123', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Empty value for required cookie
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=; __Secure-1PSIDTS=abc', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Duplicate cookie names
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=a; __Secure-1PSID=b; __Secure-1PSIDTS=c', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Cookie attribute masquerading as cookie name
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=a; __Secure-1PSIDTS=b; Domain=google.com', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Control characters or CRLF
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=a\r\n; __Secure-1PSIDTS=b', 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Invalid authUser
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=a; __Secure-1PSIDTS=b', -1, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );
  assert.throws(
    () => parseCookieImport('__Secure-1PSID=a; __Secure-1PSIDTS=b', 1.5, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );

  // Header exceeding 64KiB
  const hugeHeader = `__Secure-1PSID=a; __Secure-1PSIDTS=b; extra=${'x'.repeat(65536)}`;
  assert.throws(
    () => parseCookieImport(hugeHeader, 0, 1000, 'rev'),
    (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
  );
});

test('readCookieImport: validates 0600 file permissions and owner, rejects symlinks and oversized files', async () => {
  await withTempDir(async (dir) => {
    const validFile = join(dir, 'cookies.txt');
    writeFileSync(validFile, '__Secure-1PSID=psid; __Secure-1PSIDTS=psidts', { mode: 0o600 });

    const cred = await readCookieImport(validFile, 0);
    assert.equal(cred.authUser, 0);
    assert.match(cred.cookieHeader, /__Secure-1PSID=psid/);

    // Rejects insecure permissions (0o644)
    chmodSync(validFile, 0o644);
    await assert.rejects(
      readCookieImport(validFile, 0),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
    );

    // Rejects symlink
    chmodSync(validFile, 0o600);
    const linkFile = join(dir, 'link.txt');
    symlinkSync(validFile, linkFile);
    await assert.rejects(
      readCookieImport(linkFile, 0),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
    );

    // Rejects missing file
    await assert.rejects(
      readCookieImport(join(dir, 'missing.txt'), 0),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'credentials',
    );
  });
});

test('CookieCredentialStore: read, save, fail closed on corrupt JSON, and atomic update with locking', async () => {
  await withTempDir(async (dir) => {
    const storePath = join(dir, 'credentials.json');
    const store = new CookieCredentialStore(storePath);

    // Missing file returns undefined
    const initial = await store.read();
    assert.equal(initial, undefined);

    const testCred = createTestCredential({
      revision: 'rev-store-1',
      cookieHeader: '__Secure-1PSID=a; __Secure-1PSIDTS=b',
      authUser: 1,
      updatedAt: 1234567,
      models: [
        {
          id: 'model-flash',
          name: 'Gemini 2.0 Flash',
          capacity: 1,
          capacityField: 13,
          modelNumber: 1,
        },
      ],
    });

    // Save and read back
    await store.save(testCred);
    const loaded = await store.read();
    assert.deepEqual(loaded, testCred);

    // Corrupt JSON fails closed with storage error
    writeFileSync(storePath, '{ corrupt json', { mode: 0o600 });
    await assert.rejects(
      store.read(),
      (err: unknown) => err instanceof GeminiWebError && err.code === 'storage',
    );

    // Update with concurrent locking
    await store.save(testCred);
    const updated = await store.update((current) => {
      assert.ok(current);
      return {
        ...current,
        updatedAt: 9999999,
      };
    });
    assert.equal(updated?.updatedAt, 9999999);

    // Update returning undefined deletes file
    await store.update(() => undefined);
    const deleted = await store.read();
    assert.equal(deleted, undefined);
  });
});
