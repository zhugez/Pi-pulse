import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { OAuthCredentials } from "@earendil-works/pi-ai";
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { lockSync } from 'proper-lockfile';
import type { AntigravityOAuthCredentials } from "../types/types.js";

export const ACCOUNTS_FILE = "antigravity-accounts.json";
export const AUTH_FILE = "auth.json";
export type StoredAccount = AntigravityOAuthCredentials & {
  accountId: string;
  addedAt: number;
  lastUsedAt: number;
  cooldownUntil?: number;
  supportedModels?: string[];
  unsupportedModels?: string[];
};

export type AccountsFile = {
  version: 1;
  activeAccountId?: string;
  rotate?: boolean;
  accounts: Record<string, StoredAccount>;
};

export type AccountSummary = {
  accountId: string;
  email?: string;
  active: boolean;
  lastUsedAt: number;
  cooldown?: boolean;
};
export function accountsPath(): string {
  return join(getAgentDir(), ACCOUNTS_FILE);
}

export function authPath(): string {
  return join(getAgentDir(), AUTH_FILE);
}

export function readJsonObject(path: string, allowEmpty = false): Record<string, unknown> | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (allowEmpty && raw === '') return {};
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected a JSON object');
  return parsed as Record<string, unknown>;
}

export function writePrivateJson(...files: [path: string, value: unknown][]): void {
  const staged: { dir: string; temp: string; path: string }[] = [];
  try {
    for (const [path, value] of files) {
      const dir = mkdtempSync(join(dirname(path), '.antigravity-'));
      const temp = join(dir, 'state.json');
      staged.push({ dir, temp, path });
      writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    }
    for (const { temp, path } of staged) renameSync(temp, path);
  } finally {
    for (const { dir } of staged) rmSync(dir, { recursive: true, force: true });
  }
}

export function emptyStore(): AccountsFile {
  return { version: 1, accounts: {} };
}

export function isStoredAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== "object") return false;
  const account = value as Partial<StoredAccount>;
  return typeof account.refresh === "string" && account.refresh.length > 0;
}

export function normalizeStore(value: Record<string, unknown> | undefined): AccountsFile {
  if (!value || value.version !== 1 || !value.accounts || typeof value.accounts !== "object") {
    return emptyStore();
  }
  const accounts: Record<string, StoredAccount> = {};
  for (const [key, raw] of Object.entries(value.accounts as Record<string, unknown>)) {
    if (!isStoredAccount(raw)) continue;
    const accountId =
      typeof raw.accountId === "string" && raw.accountId.trim() ? raw.accountId : key;
    accounts[accountId] = { ...raw, accountId };
  }
  const activeAccountId =
    typeof value.activeAccountId === "string"
      ? value.activeAccountId
      : typeof value.activeEmail === "string"
        ? value.activeEmail
        : undefined;
  const rotate = typeof value.rotate === "boolean" ? value.rotate : true;
  return {
    version: 1,
    activeAccountId: activeAccountId && accounts[activeAccountId] ? activeAccountId : undefined,
    rotate,
    accounts,
  };
}

export function loadAccountStore(): AccountsFile {
  try {
    return normalizeStore(readJsonObject(accountsPath()));
  } catch {
    return emptyStore();
  }
}

export function withLockedAccounts<T>(path: string, use: (store: AccountsFile, target: string) => T): T {
  return withFileLock(path, (target) => use(normalizeStore(readJsonObject(target)), target));
}

export function updateAccounts(update: (store: AccountsFile) => boolean | undefined): void {
  withLockedAccounts(accountsPath(), (store, target) => {
    if (update(store)) writePrivateJson([target, store]);
  });
}

export function accountIdFor(credentials: OAuthCredentials): string {
  const email = (credentials as AntigravityOAuthCredentials).email?.trim().toLowerCase();
  if (email) return email;
  return `account-${createHash("sha256").update(credentials.refresh).digest("hex").slice(0, 16)}`;
}

export function accountFromCredentials(
  credentials: AntigravityOAuthCredentials,
  existing?: StoredAccount,
  preserveLastUsedAt = false,
): StoredAccount {
  const now = Date.now();
  const useExistingToken =
    existing &&
    existing.access &&
    typeof existing.expires === "number" &&
    existing.expires > (credentials.expires || 0);
  return {
    ...credentials,
    access: useExistingToken ? existing.access : credentials.access,
    expires: useExistingToken ? existing.expires : credentials.expires,
    projectId: credentials.projectId || existing?.projectId,
    email: credentials.email || existing?.email,
    accountId: existing?.accountId || accountIdFor(credentials),
    addedAt: existing?.addedAt || now,
    lastUsedAt: preserveLastUsedAt && existing ? existing.lastUsedAt : now,
    cooldownUntil: existing?.cooldownUntil,
    supportedModels: existing?.supportedModels,
    unsupportedModels: existing?.unsupportedModels,
  };
}

export function sortedAccounts(store: AccountsFile): StoredAccount[] {
  return Object.values(store.accounts).sort((a, b) => {
    if (a.addedAt !== b.addedAt) return a.addedAt - b.addedAt;
    return a.accountId.localeCompare(b.accountId);
  });
}

export function findAccount(
  store: AccountsFile,
  credentials: OAuthCredentials,
): StoredAccount | undefined {
  const email = (credentials as AntigravityOAuthCredentials).email?.trim().toLowerCase();
  return Object.values(store.accounts).find(
    (account) =>
      account.refresh === credentials.refresh ||
      (email !== undefined && account.email?.trim().toLowerCase() === email),
  );
}

export function findAccountId(store: AccountsFile, selector: string): string | undefined {
  const normalized = selector.trim().toLowerCase();
  if (!normalized) return undefined;
  const entries = sortedAccounts(store);
  if (/^\d+$/.test(normalized)) {
    const index = Number.parseInt(normalized, 10);
    if (index >= 1 && index <= entries.length) return entries[index - 1]?.accountId;
    return undefined;
  }
  return entries.find(
    (account) =>
      account.accountId.toLowerCase() === normalized ||
      account.email?.trim().toLowerCase() === normalized,
  )?.accountId;
}

export function withFileLock<T>(path: string, use: (target: string) => T): T {
  let target: string;
  try {
    target = realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || lstatSync(path, { throwIfNoEntry: false })) throw error;
    target = join(realpathSync(dirname(path)), basename(path));
  }
  const unlock = lockSync(target, { realpath: false, stale: 30_000, update: 15_000 });
  try {
    return use(target);
  } finally {
    unlock();
  }
}

export function withLockedAuth<T>(path: string, use: (auth: Record<string, unknown>, target: string) => T): T {
  return withFileLock(path, (target) => {
    let auth: Record<string, unknown>;
    try {
      auth = readJsonObject(target, true) ?? {};
    } catch {
      throw new Error('Refusing to overwrite unreadable Pi auth.json');
    }
    return use(auth, target);
  });
}
