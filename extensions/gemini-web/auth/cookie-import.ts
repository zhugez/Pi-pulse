// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import { randomUUID } from 'node:crypto';
import { isRecord } from '../../shared/guards.ts';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { GeminiWebError } from '../protocol.js';
import type { CookieCredential } from '../auth.js';

const MAX_HEADER_LENGTH = 64 * 1024; // 64 KiB
export const MAX_STORE_LENGTH = 256 * 1024; // 256 KiB
export const MAX_MODELS_COUNT = 64;

const BANNED_COOKIE_ATTRS = new Set([
  'domain',
  'path',
  'expires',
  'max-age',
  'secure',
  'httponly',
  'samesite',
  'priority',
]);

const COOKIE_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function extractCookieFromAnyInput(input: string): { cookieHeader: string; detectedSlot?: number } {
  let text = input.trim();
  let detectedSlot: number | undefined;

  // 1. Detect cURL command
  if (/^curl\s/i.test(text) || text.includes('gemini.google.com')) {
    const slotMatch = text.match(/gemini\.google\.com\/u\/(\d+)\//i);
    if (slotMatch) {
      detectedSlot = parseInt(slotMatch[1], 10);
    }
    const cookieHeaderMatch =
      text.match(/(?:-b|--cookie)\s+['"]([^'"]+)['"]/i) ||
      text.match(/(?:-b|--cookie)\s+\$['"]([^'"]+)['"]/i) ||
      text.match(/(?:-H|--header)\s+['"][Cc]ookie:\s*([^'"]+)['"]/i) ||
      text.match(/(?:-H|--header)\s+\$'[Cc]ookie:\s*([^']+)'/i) ||
      text.match(/[Cc]ookie:\s*([^\r\n"']+)/i);
    if (cookieHeaderMatch) {
      text = cookieHeaderMatch[1].trim();
    }
  }

  // 2. Detect JSON array or object (Cookie-Editor / EditThisCookie export format)
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed) && Array.isArray((parsed as Record<string, unknown>).cookies)
          ? ((parsed as Record<string, unknown>).cookies as unknown[])
          : isRecord(parsed)
            ? Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({ name, value }))
            : [];
      if (list.length > 0) {
        const parts: string[] = [];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const name = String(rec.name || rec.key || '').trim();
          const value = String(rec.value ?? '').trim();
          if (name && value && COOKIE_NAME_REGEX.test(name) && !BANNED_COOKIE_ATTRS.has(name.toLowerCase())) {
            parts.push(`${name}=${value}`);
          }
        }
        text = parts.join('; ');
      }
    } catch {
      // not JSON
    }
  }

  // 3. Strip 'Cookie:' prefix if present
  if (/^cookie:\s*/i.test(text)) {
    text = text.replace(/^cookie:\s*/i, '').trim();
  }

  return { cookieHeader: text, detectedSlot };
}

export function parseAnyCookieInput(
  rawInput: string,
  explicitAuthUser?: number,
  now = Date.now(),
  revision = randomUUID(),
): CookieCredential {
  const { cookieHeader, detectedSlot } = extractCookieFromAnyInput(rawInput);
  const resolvedAuthUser =
    typeof explicitAuthUser === 'number' && Number.isSafeInteger(explicitAuthUser) && explicitAuthUser >= 0
      ? explicitAuthUser
      : (detectedSlot ?? 0);

  return parseCookieImport(cookieHeader, resolvedAuthUser, now, revision);
}

export function parseCookieImport(
  header: string,
  authUser: number,
  now: number,
  revision: string,
): CookieCredential {
  if (typeof header !== 'string') {
    throw new GeminiWebError('credentials');
  }
  if (Buffer.byteLength(header) > MAX_HEADER_LENGTH) {
    throw new GeminiWebError('credentials');
  }
  if (typeof authUser !== 'number' || !Number.isSafeInteger(authUser) || authUser < 0) {
    throw new GeminiWebError('credentials');
  }
  if (typeof revision !== 'string' || !revision.trim()) {
    throw new GeminiWebError('credentials');
  }
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new GeminiWebError('credentials');
  }

  let trimmed = header.trim();
  if (/^cookie:\s*/i.test(trimmed)) {
    trimmed = trimmed.replace(/^cookie:\s*/i, '').trim();
  }

  // Reject embedded controls, newlines, or null bytes
  if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) {
    throw new GeminiWebError('credentials');
  }

  const rawParts = trimmed.split(';');
  const seenNames = new Set<string>();
  const pairs: Array<{ name: string; value: string }> = [];

  for (const rawPart of rawParts) {
    const part = rawPart.trim();
    if (!part) {
      continue;
    }
    const eq = part.indexOf('=');
    if (eq === -1) {
      throw new GeminiWebError('credentials');
    }
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name) {
      throw new GeminiWebError('credentials');
    }
    if (!COOKIE_NAME_REGEX.test(name)) {
      throw new GeminiWebError('credentials');
    }
    const lowerName = name.toLowerCase();
    if (BANNED_COOKIE_ATTRS.has(lowerName)) {
      throw new GeminiWebError('credentials');
    }
    if (seenNames.has(name)) {
      throw new GeminiWebError('credentials');
    }
    seenNames.add(name);
    pairs.push({ name, value });
  }

  const psid = pairs.find((p) => p.name === '__Secure-1PSID')?.value;
  const psidts = pairs.find((p) => p.name === '__Secure-1PSIDTS')?.value;

  if (!psid || !psid.trim() || !psidts || !psidts.trim()) {
    throw new GeminiWebError('credentials');
  }

  const normalizedHeader = pairs.map((p) => `${p.name}=${p.value}`).join('; ');

  return {
    version: 1,
    revision,
    cookieHeader: normalizedHeader,
    authUser,
    updatedAt: now,
    models: [],
  };
}

export async function readCookieImport(
  path: string,
  authUser: number,
  signal?: AbortSignal,
): Promise<CookieCredential> {
  signal?.throwIfAborted();
  if (typeof path !== 'string' || !path.trim()) {
    throw new GeminiWebError('credentials');
  }

  let file;
  try {
    file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    signal?.throwIfAborted();
    const stat = await file.stat();
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      (stat.mode & 0o777) !== 0o600
    ) {
      throw new GeminiWebError('credentials');
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new GeminiWebError('credentials');
    }
    const buf = Buffer.alloc(MAX_HEADER_LENGTH + 1);
    const { bytesRead } = await file.read(buf, 0, MAX_HEADER_LENGTH + 1, 0);
    signal?.throwIfAborted();
    if (bytesRead > MAX_HEADER_LENGTH) {
      throw new GeminiWebError('credentials');
    }
    const content = buf.toString('utf8', 0, bytesRead);
    const revision = randomUUID();
    return parseAnyCookieInput(content, authUser, Date.now(), revision);
  } catch (error) {
    if (error instanceof GeminiWebError) {
      throw error;
    }
    if (signal?.aborted) {
      throw error;
    }
    throw new GeminiWebError('credentials');
  } finally {
    await file?.close();
  }
}
