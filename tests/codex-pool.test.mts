import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type OAuthAuth,
} from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { createCodexPool } from "../extensions/codex-pool/provider.ts";
import { AccountStore, accountIdentity, PoolError } from "../extensions/codex-pool/store.ts";
import { makeCredential, dummyModel, makeContext, sseResponse, collectEvents } from "./helpers/codex-pool.ts";

test("1. Stable IDs, duplicate login replacement, ambiguous prefixes, preferred removal", async () => {
  const cred1 = makeCredential("user-1", "acc-aaa");
  const cred2 = makeCredential("user-2", "acc-bbb");

  const id1 = accountIdentity(cred1);
  const id1Again = accountIdentity(cred1);
  assert.equal(id1, id1Again);
  assert.equal(id1, createHash("sha256").update(`acc-aaa\0user-1`).digest("hex"));

  const id2 = accountIdentity(cred2);
  assert.notEqual(id1, id2);

  // Rejects invalid JWT claims
  assert.throws(() => accountIdentity({ ...cred1, access: "invalid.jwt.token" }), PoolError);
  assert.throws(() => accountIdentity({ ...cred1, accountId: "mismatch" }), PoolError);

  const dir = await mkdtemp(join(tmpdir(), "codex-test-1-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    // Initial empty read
    const initial = await store.read();
    assert.deepEqual(initial, { version: 1, accounts: [] });

    // Add first account
    const addedId1 = await store.add(cred1);
    assert.equal(addedId1, id1);
    let data = await store.read();
    assert.equal(data.accounts.length, 1);
    assert.equal(data.preferred, id1);

    // Add second account
    const addedId2 = await store.add(cred2);
    assert.equal(addedId2, id2);
    data = await store.read();
    assert.equal(data.accounts.length, 2);
    assert.equal(data.preferred, id1); // preferred stays first added

    // Duplicate login replacement with updated token
    const cred1Updated = makeCredential("user-1", "acc-aaa", "ref-updated", Date.now() + 7_200_000);
    const addedId1Again = await store.add(cred1Updated);
    assert.equal(addedId1Again, id1);
    data = await store.read();
    assert.equal(data.accounts.length, 2); // Still 2, not 3
    assert.equal(data.accounts.find((a) => a.id === id1)?.credential.refresh, "ref-updated");

    // Ambiguous prefixes / nonexistent
    await assert.rejects(store.manage("switch", "nonexistent"), PoolError);
    await assert.rejects(store.manage("switch", ""), PoolError);

    // Switch preferred account
    const switched = await store.manage("switch", id2.slice(0, 8));
    assert.equal(switched, id2);
    data = await store.read();
    assert.equal(data.preferred, id2);

    // Remove preferred account -> preferred updates to remaining account
    const removedId2 = await store.manage("remove", id2.slice(0, 8));
    assert.equal(removedId2, id2);
    data = await store.read();
    assert.equal(data.accounts.length, 1);
    assert.equal(data.preferred, id1);

    // Remove last account -> preferred becomes undefined
    const removedId1 = await store.manage("remove", id1.slice(0, 8));
    assert.equal(removedId1, id1);
    data = await store.read();
    assert.equal(data.accounts.length, 0);
    assert.equal(data.preferred, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("2. Private atomic persistence; reject malformed/insecure/symlink stores", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-2-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);
    const cred = makeCredential("user-sec", "acc-sec");

    await store.add(cred);

    // Verify 0600 file permissions on POSIX
    const stat = await lstat(storePath);
    assert.equal(stat.mode & 0o777, 0o600);

    // Reject insecure permissions (0644)
    await chmod(storePath, 0o644);
    await assert.rejects(store.read(), PoolError);
    await chmod(storePath, 0o600); // restore

    // Reject malformed JSON
    await writeFile(storePath, "not json content\n", { mode: 0o600 });
    await assert.rejects(store.read(), PoolError);

    // Reject invalid schema
    await writeFile(storePath, JSON.stringify({ version: 99, accounts: "invalid" }) + "\n", { mode: 0o600 });
    await assert.rejects(store.read(), PoolError);

    // Reject symlink store on read
    const validStorePath = join(dir, "valid-accounts.json");
    const validStore = new AccountStore(validStorePath);
    await validStore.add(cred);

    const symlinkPath = join(dir, "symlinked-accounts.json");
    await symlink(validStorePath, symlinkPath);
    const symlinkStore = new AccountStore(symlinkPath);
    await assert.rejects(symlinkStore.read(), PoolError);

    // Reject saving over a symlink
    await assert.rejects(symlinkStore.save({ version: 1, accounts: [] }), PoolError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("3. Two processes refresh once; rotated token survives concurrent updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-3-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store1 = new AccountStore(storePath);
    const store2 = new AccountStore(storePath);

    // Account with expired credential (expires in the past)
    const initialCred = makeCredential("user-rot", "acc-rot", "ref-initial", Date.now() - 1000);
    await store1.add(initialCred);

    let refreshCount = 0;
    const fakeOAuth: OAuthAuth = {
      name: "Fake Codex",
      isSubscription: true,
      login: async () => initialCred,
      refresh: async (credential) => {
        refreshCount += 1;
        // Verify only initial token was passed for exchange
        assert.equal(credential.refresh, "ref-initial");
        await sleep(35); // Contention window while lock is held
        return makeCredential("user-rot", "acc-rot", "ref-rotated", Date.now() + 3_600_000);
      },
      toAuth: async (c) => ({ apiKey: c.access }),
    };

    const native1 = { ...openaiCodexProvider(), auth: { ...openaiCodexProvider().auth, oauth: fakeOAuth } };
    const native2 = { ...openaiCodexProvider(), auth: { ...openaiCodexProvider().auth, oauth: fakeOAuth } };
    const pool1 = createCodexPool(store1, native1);
    const pool2 = createCodexPool(store2, native2);

    const mockFetch = async () => sseResponse([
      JSON.stringify({ type: "response.created", response: { id: "resp_ok" } }),
      JSON.stringify({ type: "response.completed", response: { id: "resp_ok", status: "completed" } }),
    ]);

    // Concurrently trigger streaming from both pools
    const [events1, events2] = await Promise.all([
      collectEvents(pool1.provider.streamSimple(dummyModel, makeContext(), { fetch: mockFetch, sessionId: "s1" })),
      collectEvents(pool2.provider.streamSimple(dummyModel, makeContext(), { fetch: mockFetch, sessionId: "s2" })),
    ]);

    assert.equal(events1.at(-1)?.type, "done");
    assert.equal(events2.at(-1)?.type, "done");

    // Exactly one refresh call across both pools!
    assert.equal(refreshCount, 1);

    // Verify rotated token is durably on disk with needsLogin cleared
    const onDisk = await store1.read();
    assert.equal(onDisk.accounts[0]?.credential.refresh, "ref-rotated");
    assert.equal(onDisk.accounts[0]?.needsLogin, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("4. Refresh abort/crash/save failure fails closed; lock waiting honors abort", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-4-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    const expiredCred = makeCredential("user-fail", "acc-fail", "ref-fail", Date.now() - 1000);
    await store.add(expiredCred);

    // Refresh throws network/exchange error
    const failingOAuth: OAuthAuth = {
      name: "Fake Codex",
      isSubscription: true,
      login: async () => expiredCred,
      refresh: async () => {
        throw new Error("Token refresh exchange failure");
      },
      toAuth: async (c) => ({ apiKey: c.access }),
    };

    const pool = createCodexPool(store, {
      ...openaiCodexProvider(),
      auth: { ...openaiCodexProvider().auth, oauth: failingOAuth },
    });

    const events = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { sessionId: "s" }));
    assert.equal(events.at(-1)?.type, "error");

    // The account on disk MUST now have needsLogin: true (fail closed)
    const onDisk = await store.read();
    assert.equal(onDisk.accounts[0]?.needsLogin, true);

    // Subsequent attempts to select immediately fail without re-refreshing
    const retryEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { sessionId: "s" }));
    assert.equal(retryEvents.at(-1)?.type, "error");
    const retryError = retryEvents.at(-1) as { error: { errorMessage: string } };
    assert.match(retryError.error.errorMessage, /Codex pool exhausted/);

    // Lock waiting honors abort signal
    const lockDir = `${storePath}.lock`;
    await mkdir(lockDir, { mode: 0o700 });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);

    await assert.rejects(
      store.update(async () => "done", controller.signal),
      (err: Error) => err.name === "AbortError",
    );

    // Lock directory must NOT have been stolen or deleted by the aborted process
    const stat = await lstat(lockDir);
    assert.equal(stat.isDirectory(), true);

    await rm(lockDir, { recursive: true, force: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
