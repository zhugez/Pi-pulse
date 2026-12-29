import type { AntigravityApiKey } from "../types/types.js";
import {
  accountsPath,
  writePrivateJson,
  loadAccountStore,
  withLockedAccounts,
  updateAccounts,
  sortedAccounts,
} from './account-store.js';
import type { StoredAccount, AccountsFile } from './account-store.js';
import { syncCurrentAuth, ensureFresh, apiKeyFor, commitRefreshedAccount } from './account-credentials.js';

export function normalizeModelFamily(modelId: string): string {
  const lower = modelId.trim().toLowerCase();
  if (lower === "gemini-3-flash-agent") return "gemini-3.5-flash";
  if (lower === "gemini-pro-agent") return "gemini-3.1-pro";
  return lower.replace(
    /(?:-tiered)?-(?:extra-low|extra-high|minimal|low|medium|xhigh|high|thinking|tiered|disabled)$/i,
    "",
  );
}
export function findAccountByTokenOrId(
  store: AccountsFile,
  tokenOrAccountId: string,
): StoredAccount | undefined {
  return Object.values(store.accounts).find(
    (acc) =>
      acc.access === tokenOrAccountId ||
      acc.accountId === tokenOrAccountId ||
      acc.email === tokenOrAccountId,
  );
}

export function markAccountCooldown(tokenOrAccountId: string, durationMs = 60_000): void {
  updateAccounts((store) => {
    const account = findAccountByTokenOrId(store, tokenOrAccountId);
    if (!account) return;
    account.cooldownUntil = Date.now() + Math.max(durationMs, 5_000);
    return true;
  });
}

export function markAccountModelUnsupported(tokenOrAccountId: string, modelId: string): void {
  if (!modelId) return;
  updateAccounts((store) => {
    const account = findAccountByTokenOrId(store, tokenOrAccountId);
    if (!account) return;
    const family = normalizeModelFamily(modelId);
    const unsupported = new Set(account.unsupportedModels ?? []);
    unsupported.add(family);
    account.unsupportedModels = [...unsupported].sort();
    if (account.supportedModels) {
      account.supportedModels = account.supportedModels.filter((m) => m !== family && m !== modelId);
    }
    return true;
  });
}

export function recordAccountModelCatalog(
  tokenOrAccountId: string,
  rawModels:
    | Record<string, { isInternal?: unknown; disabled?: unknown; [key: string]: unknown }>
    | undefined,
): void {
  if (!rawModels) return;
  updateAccounts((store) => {
    const account = findAccountByTokenOrId(store, tokenOrAccountId);
    if (!account) return;

    const supported = new Set<string>();
    const disabled = new Set<string>(account.unsupportedModels ?? []);

    for (const [runtimeId, info] of Object.entries(rawModels)) {
      if (!/^(gemini-|claude-|gpt-oss-)/i.test(runtimeId) || /\s/.test(runtimeId)) continue;
      if (/^(chat_|tab_)/i.test(runtimeId) || /image/i.test(runtimeId)) continue;
      if (info?.isInternal) continue;
      const family = normalizeModelFamily(runtimeId);
      if (/-disabled$/i.test(runtimeId) || info?.disabled === true) {
        disabled.add(family);
      } else {
        supported.add(family);
      }
    }

    for (const model of supported) disabled.delete(model);
    if (supported.size > 0) account.supportedModels = [...supported].sort();
    account.unsupportedModels = disabled.size > 0 ? [...disabled].sort() : undefined;
    return true;
  });
}

export async function listAccountApiKeys(): Promise<AntigravityApiKey[]> {
  syncCurrentAuth();
  const store = loadAccountStore();
  const accounts = sortedAccounts(store);
  if (accounts.length === 0) return [];
  const keys: AntigravityApiKey[] = [];
  for (const candidate of accounts) {
    try {
      const account = commitRefreshedAccount(candidate, await ensureFresh(candidate), false);
      if (account?.access) keys.push(apiKeyFor(account));
    } catch {
      // Ignore accounts whose refresh token fails during catalog discovery
    }
  }
  return keys;
}

export function setAccountRotation(enabled?: boolean): boolean {
  return withLockedAccounts(accountsPath(), (store, target) => {
    store.rotate = enabled ?? store.rotate === false;
    writePrivateJson([target, store]);
    return store.rotate;
  });
}

export function isAccountRotationEnabled(): boolean {
  const store = loadAccountStore();
  return store.rotate !== false;
}

export function isModelExplicitlyUnsupported(account: StoredAccount, modelId: string | undefined): boolean {
  if (!modelId || !account.unsupportedModels?.length) return false;
  const family = normalizeModelFamily(modelId);
  const raw = modelId.trim().toLowerCase();
  return account.unsupportedModels.some((m) => m === family || m === raw);
}

export function isAccountEligibleForModel(
  account: StoredAccount,
  modelId: string | undefined,
  allAccounts: StoredAccount[],
): boolean {
  if (!modelId) return true;
  if (isModelExplicitlyUnsupported(account, modelId)) return false;
  const family = normalizeModelFamily(modelId);
  const raw = modelId.trim().toLowerCase();
  const anyAccountExplicitlySupports = allAccounts.some((acc) =>
    acc.supportedModels?.some((m) => m === family || m === raw),
  );
  if (
    anyAccountExplicitlySupports &&
    Array.isArray(account.supportedModels) &&
    account.supportedModels.length > 0 &&
    !account.supportedModels.some((m) => m === family || m === raw)
  ) {
    return false;
  }
  return true;
}

export function accountModelPriority(account: StoredAccount, modelId: string | undefined): number {
  if (!modelId) return 0;
  const family = normalizeModelFamily(modelId);
  const raw = modelId.trim().toLowerCase();
  if (account.supportedModels?.some((m) => m === family || m === raw)) return 0;
  if (!account.supportedModels || account.supportedModels.length === 0) return 1;
  return 2;
}

/**
 * Proactively selects the next account to use before sending a request.
 * Rotates through available accounts using least-recently-used selection
 * while skipping accounts that are currently on cooldown or lack the requested model.
 */
export async function acquireNextAccount(modelId?: string): Promise<AntigravityApiKey | undefined> {
  syncCurrentAuth();
  const store = loadAccountStore();
  const accounts = Object.values(store.accounts);
  if (accounts.length === 0) return undefined;

  // If rotation is explicitly disabled, stick to the active account unless it is known
  // not to support the requested model while another linked account does.
  if (store.rotate === false) {
    const active =
      (store.activeAccountId && store.accounts[store.activeAccountId]) || accounts[0];
    if (active && isAccountEligibleForModel(active, modelId, accounts)) {
      try {
        const account = commitRefreshedAccount(active, await ensureFresh(active), true);
        return account ? apiKeyFor(account) : undefined;
      } catch {
        return undefined;
      }
    }
  }

  const now = Date.now();
  const eligible = accounts.filter((acc) => isAccountEligibleForModel(acc, modelId, accounts));
  const pool = eligible.length > 0 ? eligible : accounts;

  // Prioritize model support, then non-cooldown accounts, then least-recently-used
  const candidates = [...pool].sort((a, b) => {
    const aPrio = accountModelPriority(a, modelId);
    const bPrio = accountModelPriority(b, modelId);
    if (aPrio !== bPrio) return aPrio - bPrio;
    const aCool = (a.cooldownUntil ?? 0) > now;
    const bCool = (b.cooldownUntil ?? 0) > now;
    if (aCool !== bCool) return aCool ? 1 : -1;
    return (a.lastUsedAt || 0) - (b.lastUsedAt || 0);
  });

  for (const candidate of candidates) {
    try {
      const fresh = await ensureFresh(candidate);
      if (!fresh.access) continue;
      const account = commitRefreshedAccount(candidate, fresh, true);
      if (account) return apiKeyFor(account);
    } catch {
      // Skip account if token refresh fails
    }
  }
  return undefined;
}

/**
 * Switch to the next stored account that has not already been tried in this request.
 * Used when Antigravity returns a hard quota wall (HTTP 429) or model unavailable (HTTP 404).
 */
export async function failoverToNextAccount(
  triedAccessTokens: ReadonlySet<string>,
  modelId?: string,
): Promise<AntigravityApiKey | undefined> {
  syncCurrentAuth();
  const store = loadAccountStore();
  const now = Date.now();
  const allAccounts = Object.values(store.accounts);
  const untried = allAccounts.filter(
    (account) =>
      !triedAccessTokens.has(account.access) && !isModelExplicitlyUnsupported(account, modelId),
  );
  const eligible = untried.filter((acc) => isAccountEligibleForModel(acc, modelId, allAccounts));
  const pool = eligible.length > 0 ? eligible : untried;

  const candidates = [...pool].sort((a, b) => {
    const aPrio = accountModelPriority(a, modelId);
    const bPrio = accountModelPriority(b, modelId);
    if (aPrio !== bPrio) return aPrio - bPrio;
    const aCool = (a.cooldownUntil ?? 0) > now;
    const bCool = (b.cooldownUntil ?? 0) > now;
    if (aCool !== bCool) return aCool ? 1 : -1;
    return (a.lastUsedAt || 0) - (b.lastUsedAt || 0);
  });

  for (const candidate of candidates) {
    try {
      const fresh = await ensureFresh(candidate);
      if (!fresh.access || triedAccessTokens.has(fresh.access)) continue;
      const account = commitRefreshedAccount(candidate, fresh, true);
      if (account) return apiKeyFor(account);
    } catch {
      // Skip accounts whose refresh token is no longer valid.
    }
  }
  return undefined;
}
