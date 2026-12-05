import { isDeepStrictEqual } from 'node:util';
import { defaultProjectId } from "../client/client.js";
import { PROVIDER_ID } from '../models/models.js';
import type { AntigravityApiKey, AntigravityOAuthCredentials } from "../types/types.js";
import { refreshAntigravityToken } from "./oauth.js";
import { authPath, readJsonObject, updateAccounts, accountFromCredentials, findAccount } from './account-store.js';
import type { StoredAccount, AccountsFile } from './account-store.js';

const REFRESH_SKEW_MS = 5 * 60 * 1000;

export function importCurrentAuth(store: AccountsFile, current: unknown): string | undefined {
  if (!current || typeof current !== "object") return undefined;
  const record = current as Record<string, unknown>;
  if (typeof record.refresh !== "string" || !record.refresh) return undefined;
  const credentials = {
    access: typeof record.access === "string" ? record.access : "",
    refresh: record.refresh,
    expires: typeof record.expires === "number" ? record.expires : 0,
    projectId: typeof record.projectId === "string" ? record.projectId : undefined,
    email: typeof record.email === "string" ? record.email : undefined,
  };
  const existing = findAccount(store, credentials);
  const account =
    existing && existing.expires > credentials.expires ? existing : accountFromCredentials(credentials, existing, true);
  store.accounts[account.accountId] = account;
  if (!store.activeAccountId || !store.accounts[store.activeAccountId]) {
    store.activeAccountId = account.accountId;
  }
  return account.accountId;
}

export function importCanonicalAuth(store: AccountsFile): string | undefined {
  let current: unknown;
  try {
    current = readJsonObject(authPath(), true)?.[PROVIDER_ID];
  } catch {
    return undefined;
  }
  return importCurrentAuth(store, current);
}

export function syncCurrentAuth(): void {
  updateAccounts((store) => Boolean(importCanonicalAuth(store)));
}
export async function ensureFresh(account: StoredAccount): Promise<StoredAccount> {
  if (account.access && account.expires > Date.now() + REFRESH_SKEW_MS) return account;
  const refreshed = await refreshAntigravityToken(account);
  return {
    ...accountFromCredentials(refreshed, account),
    lastUsedAt: account.lastUsedAt,
  };
}

export function apiKeyFor(account: StoredAccount): AntigravityApiKey {
  const email = account.email?.trim();
  return {
    token: account.access,
    projectId: account.projectId || defaultProjectId(email || "antigravity-default"),
  };
}

export function credentialFields({ email, access, refresh, expires, projectId }: AntigravityOAuthCredentials) {
  return { email, access, refresh, expires, projectId };
}

export function commitRefreshedAccount(
  previous: StoredAccount,
  refreshed: AntigravityOAuthCredentials,
  used: boolean,
): StoredAccount | undefined {
  let result: StoredAccount | undefined;
  updateAccounts((store) => {
    const current = store.accounts[previous.accountId];
    if (
      !current ||
      current.addedAt !== previous.addedAt ||
      !isDeepStrictEqual(credentialFields(current), credentialFields(previous))
    )
      return;
    const fields = credentialFields(refreshed);
    result = { ...current, ...fields, lastUsedAt: used ? Date.now() : current.lastUsedAt };
    if (!used && isDeepStrictEqual(fields, credentialFields(current))) return false;
    store.accounts[current.accountId] = result;
    return true;
  });
  return result;
}
