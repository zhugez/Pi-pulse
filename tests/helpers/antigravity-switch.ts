import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from "node:os";
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export function profile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'ag-auth-review-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, authPath: join(dir, 'auth.json'), linkedPath: join(dir, 'antigravity-accounts.json') };
}

export function credentials(name: string, expires = Date.now() + 3600_000) {
  return {
    type: 'oauth',
    email: `${name}@example.test`,
    access: `${name}-access`,
    refresh: `${name}-refresh`,
    expires,
    projectId: 'test-project',
  };
}

export function seedSelection(t: TestContext, expires?: number, activeExpires?: number) {
  const paths = profile(t);
  const a = credentials('a', activeExpires);
  const b = credentials('b', expires);
  const auth = { 'antigravity-pool': a };
  const store = {
    version: 1,
    activeAccountId: 'a',
    rotate: true,
    accounts: {
      a: { ...a, accountId: 'a', addedAt: 1, lastUsedAt: 1 },
      b: { ...b, accountId: 'b', addedAt: 2, lastUsedAt: 2 },
    },
  };
  writeFileSync(paths.authPath, JSON.stringify(auth));
  writeFileSync(paths.linkedPath, JSON.stringify(store));
  return { ...paths, auth, store, a, b };
}
