import { isDeepStrictEqual } from 'node:util';
import type { OAuthCredentials } from "@earendil-works/pi-ai";
import { LEGACY_PROVIDER_ID, PROVIDER_ID } from '../models/models.js';
import type { AntigravityOAuthCredentials } from "../types/types.js";
import { refreshAntigravityToken } from "./oauth.js";
import {
  accountsPath,
  authPath,
  writePrivateJson,
  loadAccountStore,
  withLockedAccounts,
  updateAccounts,
  accountFromCredentials,
  sortedAccounts,
  findAccount,
  findAccountId,
  withLockedAuth,
} from './account-store.js';
import type { StoredAccount, AccountsFile, AccountSummary } from './account-store.js';
import {
  importCurrentAuth,
  importCanonicalAuth,
  syncCurrentAuth,
  ensureFresh,
  credentialFields,
  commitRefreshedAccount,
} from './account-credentials.js';

export { loadAccountStore, syncCurrentAuth };
export type { StoredAccount, AccountSummary };
export {
  acquireNextAccount,
  failoverToNextAccount,
  isAccountRotationEnabled,
  listAccountApiKeys,
  markAccountCooldown,
  markAccountModelUnsupported,
  normalizeModelFamily,
  recordAccountModelCatalog,
  setAccountRotation,
} from './account-rotation.js';

export function migrateLegacyAntigravityAuth(): 'migrated' | 'collision' | 'absent' | 'invalid' {
  return withLockedAuth(authPath(), (auth, target) => {
    if (!Object.hasOwn(auth, LEGACY_PROVIDER_ID)) return 'absent';
    if (Object.hasOwn(auth, PROVIDER_ID)) return 'collision';
    const legacy = auth[LEGACY_PROVIDER_ID] as Partial<AntigravityOAuthCredentials & { type: string }> | undefined;
    if (
      legacy?.type !== 'oauth' ||
      typeof legacy.refresh !== 'string' ||
      !legacy.refresh.trim() ||
      typeof legacy.access !== 'string' ||
      typeof legacy.expires !== 'number' ||
      !Number.isFinite(legacy.expires)
    )
      return 'invalid';
    auth[PROVIDER_ID] = legacy;
    delete auth[LEGACY_PROVIDER_ID];
    writePrivateJson([target, auth]);
    return 'migrated';
  });
}

export function rememberAccount(credentials: AntigravityOAuthCredentials): void {
  updateAccounts((store) => {
    importCanonicalAuth(store);
    const account = accountFromCredentials(credentials, findAccount(store, credentials));
    store.accounts[account.accountId] = account;
    store.activeAccountId = account.accountId;
    return true;
  });
}

export async function refreshRememberedAccount(credentials: OAuthCredentials): Promise<AntigravityOAuthCredentials> {
  const linked = findAccount(loadAccountStore(), credentials);
  const refreshed = await refreshAntigravityToken(linked ?? credentials);
  if (linked && !commitRefreshedAccount(linked, refreshed, false)) {
    throw new Error('Antigravity linked credentials changed during refresh. Retry the request.');
  }
  return refreshed;
}

export function listAccounts(): AccountSummary[] {
  syncCurrentAuth();
  const store = loadAccountStore();
  const now = Date.now();
  return sortedAccounts(store).map((account) => ({
    accountId: account.accountId,
    email: account.email,
    active: account.accountId === store.activeAccountId,
    lastUsedAt: account.lastUsedAt,
    cooldown: Boolean(account.cooldownUntil && account.cooldownUntil > now),
  }));
}

async function changeAccountSelection(selector: string, action: 'switch' | 'remove') {
  const authFile = authPath();
  const linkedFile = accountsPath();
  function readSelection(store: AccountsFile, auth: Record<string, unknown>, target: string) {
    const { activeAccountId, rotate } = store;
    const linked = { ...store.accounts };
    const canonical = auth[PROVIDER_ID];
    const canonicalId = importCurrentAuth(store, canonical);
    const accountId = findAccountId(store, selector);
    if (!accountId) return undefined;
    const removingActive = store.activeAccountId === accountId;
    const changesAuth = action === 'switch' || removingActive || canonicalId === accountId;
    const selectsAccount = action === 'switch' || removingActive;
    const next =
      action === 'switch'
        ? store.accounts[accountId]
        : removingActive
          ? sortedAccounts(store)
              .filter((a) => a.accountId !== accountId)
              .sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
          : changesAuth && store.activeAccountId
            ? store.accounts[store.activeAccountId]
            : undefined;
    const ids = new Set([accountId, next?.accountId]);
    const credentials = [...ids].map((id) =>
      id && linked[id] ? [linked[id].addedAt, credentialFields(linked[id])] : undefined,
    );
    const version = [
      target,
      canonical,
      activeAccountId,
      rotate,
      accountId,
      canonicalId,
      changesAuth,
      next?.accountId,
      credentials,
    ];
    return { accountId, next, selectsAccount, changesAuth, version };
  }

  const before = withLockedAuth(authFile, (auth, target) =>
    withLockedAccounts(linkedFile, (store) => readSelection(store, auth, target)),
  );
  if (!before) throw new Error(`Antigravity account not found: ${selector}`);
  const fresh = before.selectsAccount && before.next ? await ensureFresh(before.next) : undefined;
  return withLockedAuth(authFile, (auth, target) =>
    withLockedAccounts(linkedFile, (store, linkedTarget) => {
      const current = readSelection(store, auth, target);
      if (!current || !isDeepStrictEqual(current.version, before.version)) {
        throw new Error('Antigravity account selection changed. Retry the command.');
      }
      const { accountId, next, selectsAccount, changesAuth } = current;
      if (action === 'remove') delete store.accounts[accountId];
      else store.rotate = false;
      const account = fresh && next ? { ...next, ...credentialFields(fresh), lastUsedAt: Date.now() } : next;
      if (selectsAccount) {
        if (account) store.accounts[account.accountId] = account;
        store.activeAccountId = account?.accountId;
      }
      if (changesAuth) {
        if (account) auth[PROVIDER_ID] = { type: 'oauth', ...credentialFields(account) };
        else delete auth[PROVIDER_ID];
        writePrivateJson([target, auth], [linkedTarget, store]);
      } else {
        writePrivateJson([linkedTarget, store]);
      }
      return selectsAccount ? account : undefined;
    }),
  );
}

export async function activateAccount(selector: string): Promise<StoredAccount> {
  return (await changeAccountSelection(selector, 'switch'))!;
}

export function removeAccount(selector: string): Promise<StoredAccount | undefined> {
  return changeAccountSelection(selector, 'remove');
}

