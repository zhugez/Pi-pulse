// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import { GeminiWebError } from '../protocol.js';

export const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const SAFE_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-length',
  'retry-after',
  'date',
  'server',
  'x-request-id',
]);

export function filterSafeHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (SAFE_RESPONSE_HEADERS.has(lower)) {
      result[lower] = value;
    }
  });
  return result;
}

export function getSetCookieHeaders(headers: Headers): string[] {
  if (typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function') {
    return (headers as unknown as { getSetCookie: () => string[] }).getSetCookie();
  }
  const raw = headers.get('set-cookie');
  if (!raw) return [];
  return raw.split(/,\s*(?=[!#$%&'*+\-.^_`|~0-9A-Za-z]+=[^;])/);
}

export function mergeSetCookieHeaders(
  currentHeader: string,
  setCookieHeaders: string[],
  source: 'rotation' | 'gemini',
  now: number,
): string {
  if (!setCookieHeaders.length) {
    return currentHeader;
  }
  const existing = currentHeader
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const eq = p.indexOf('=');
      return eq === -1 ? { name: p, value: '' } : { name: p.slice(0, eq).trim(), value: p.slice(eq + 1).trim() };
    });

  for (const raw of setCookieHeaders) {
    const parts = raw
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    if (!parts.length) continue;
    const first = parts[0];
    const eq = first.indexOf('=');
    if (eq === -1) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name) continue;

    let isSecure = false;
    let explicitDomain: string | undefined;
    let path: string | undefined;
    let maxAge: number | undefined;
    let expires: number | undefined;

    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i];
      const attrEq = attr.indexOf('=');
      const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
      const attrVal = attrEq === -1 ? '' : attr.slice(attrEq + 1).trim();

      if (attrName === 'secure') {
        isSecure = true;
      } else if (attrName === 'domain') {
        explicitDomain = attrVal.toLowerCase().replace(/^\./, '');
      } else if (attrName === 'path') {
        path = attrVal;
      } else if (attrName === 'max-age') {
        const parsed = Number.parseInt(attrVal, 10);
        if (!Number.isNaN(parsed)) {
          maxAge = parsed;
        }
      } else if (attrName === 'expires') {
        const parsed = Date.parse(attrVal);
        if (!Number.isNaN(parsed)) {
          expires = parsed;
        }
      }
    }

    if (name.startsWith('__Secure-') && !isSecure) {
      continue;
    }

    // Path boundary: must apply to root '/' so it covers Google/Gemini RPC paths
    if (path !== undefined && path !== '/' && path !== '') {
      continue;
    }

    if (source === 'rotation') {
      // Rotation on accounts.google.com: only accept intended rotation auth cookies
      if (
        name !== '__Secure-1PSIDTS' &&
        name !== '__Secure-1PSID' &&
        name !== '__Secure-3PSIDTS' &&
        name !== '__Secure-3PSID'
      ) {
        continue;
      }
      // Must have explicit shared .google.com / google.com domain; never promote host-only accounts cookies
      if (!explicitDomain || (explicitDomain !== 'google.com' && explicitDomain !== '.google.com')) {
        continue;
      }
    } else if (source === 'gemini') {
      if (explicitDomain && explicitDomain !== 'gemini.google.com' && explicitDomain !== 'google.com') {
        continue;
      }
    }

    // Expiry check: Max-Age takes precedence over Expires
    let isDelete = false;
    if (maxAge !== undefined) {
      if (maxAge <= 0) {
        isDelete = true;
      }
    } else if (expires !== undefined) {
      if (expires <= now) {
        isDelete = true;
      }
    }

    const idx = existing.findIndex((e) => e.name === name);
    if (isDelete) {
      if (idx !== -1) {
        existing.splice(idx, 1);
      }
    } else {
      if (idx !== -1) {
        existing[idx] = { name, value };
      } else {
        existing.push({ name, value });
      }
    }
  }

  // Auth deletion fail-closed: required credentials must remain present
  const hasPsid = existing.some((e) => e.name === '__Secure-1PSID' && e.value.length > 0);
  const hasPsidts = existing.some((e) => e.name === '__Secure-1PSIDTS' && e.value.length > 0);
  if (!hasPsid || !hasPsidts) {
    throw new GeminiWebError('auth');
  }

  return existing.map((e) => `${e.name}=${e.value}`).join('; ');
}

export function validateTimeoutMs(timeoutMs?: number, defaultMs = 30_000): number {
  if (timeoutMs === undefined) return defaultMs;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600_000) {
    throw new GeminiWebError('protocol');
  }
  return timeoutMs;
}

export function createTimeoutSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
  closeSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const timeoutController = new AbortController();
  let timer: NodeJS.Timeout | undefined;

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timeoutController.abort(new GeminiWebError('network'));
    }, timeoutMs);
  }

  const signals: AbortSignal[] = [timeoutController.signal];
  if (callerSignal) signals.push(callerSignal);
  if (closeSignal) signals.push(closeSignal);
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  const cleanup = () => {
    if (timer) clearTimeout(timer);
  };

  return { signal, cleanup };
}

export async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore cancel error
  }
}

export async function validateResponseStatus(response: Response): Promise<void> {
  if (response.status === 200) {
    return;
  }
  await cancelResponseBody(response);
  if ((response.status >= 300 && response.status < 400) || response.status === 0) {
    throw new GeminiWebError('auth');
  }
  if (response.status === 401 || response.status === 403) {
    throw new GeminiWebError('auth');
  }
  throw new GeminiWebError('http', response.status);
}
