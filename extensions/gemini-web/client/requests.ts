// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import type { CookieCredential } from '../auth.js';
import {
  GeminiWebError,
  buildDiscoveryRequest,
  decodeWebFrames,
  parseBootstrap,
  parseGeneration,
  parseModelCatalog,
  type WebBootstrap,
  type WebGeneration,
  type WebModel,
  type WebSession,
  type WebWireRequest,
} from '../protocol.js';
import { readBoundedBody } from './body.js';
import {
  CHROME_USER_AGENT,
  cancelResponseBody,
  createTimeoutSignal,
  filterSafeHeaders,
  getSetCookieHeaders,
  mergeSetCookieHeaders,
  validateResponseStatus,
  validateTimeoutMs,
} from './http.js';
import type { WebRequestOptions } from './types.js';

export type ClientRequestContext = Readonly<{
  getFetch: () => typeof globalThis.fetch;
  closeSignal: AbortSignal;
  isClosed: () => boolean;
  now: () => number;
  nextRequestNumber: () => number;
  clearCachedBootstrap: () => void;
}>;

export async function rotateCookies(
  ctx: ClientRequestContext,
  cred: CookieCredential,
  options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
): Promise<string | undefined> {
  const timeoutMs = validateTimeoutMs(options?.timeoutMs, 5_000);
  const activeFetch = ctx.getFetch();
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, options?.signal, ctx.closeSignal);

  try {
    const pairs = cred.cookieHeader
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    const psid = pairs.find((p) => p.startsWith('__Secure-1PSID='));
    const psidts = pairs.find((p) => p.startsWith('__Secure-1PSIDTS='));

    if (!psid) {
      throw new GeminiWebError('credentials');
    }

    const narrowParts = [psid];
    if (psidts) {
      narrowParts.push(psidts);
    }
    const narrowCookie = narrowParts.join('; ');

    let response: Response;
    try {
      response = await activeFetch('https://accounts.google.com/RotateCookies', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': CHROME_USER_AGENT,
          Cookie: narrowCookie,
        },
        body: '[000,"-0000000000000000000"]',
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (ctx.isClosed()) throw new GeminiWebError('closed');
      if (options?.signal?.aborted) throw options.signal.reason;
      throw new GeminiWebError('auth');
    }

    if ((response.status >= 300 && response.status < 400) || response.status === 0) {
      await cancelResponseBody(response);
      throw new GeminiWebError('auth');
    }

    if (response.status !== 200) {
      await cancelResponseBody(response);
      throw new GeminiWebError('auth');
    }

    const setCookieHeaders = getSetCookieHeaders(response.headers);
    const nowFn = ctx.now;
    const updated = mergeSetCookieHeaders(cred.cookieHeader, setCookieHeaders, 'rotation', nowFn());
    await cancelResponseBody(response);
    return updated !== cred.cookieHeader ? updated : undefined;
  } finally {
    cleanup();
  }
}

export async function fetchBootstrap(
  ctx: ClientRequestContext,
  cred: CookieCredential,
  options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
): Promise<{ bootstrap: WebBootstrap; cookieHeader: string }> {
  const timeoutMs = validateTimeoutMs(options?.timeoutMs, 30_000);
  const activeFetch = ctx.getFetch();
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, options?.signal, ctx.closeSignal);

  try {
    const url = `https://gemini.google.com/u/${cred.authUser}/app?hl=en`;
    let response: Response;
    try {
      response = await activeFetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          Origin: 'https://gemini.google.com',
          Referer: 'https://gemini.google.com/',
          'User-Agent': CHROME_USER_AGENT,
          'X-Same-Domain': '1',
          Cookie: cred.cookieHeader,
        },
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (ctx.isClosed()) throw new GeminiWebError('closed');
      if (options?.signal?.aborted) throw options.signal.reason;
      throw new GeminiWebError('network');
    }

    if (response.status === 301 || response.status === 302) {
      const loc = response.headers.get('location');
      if (loc && (loc === '/app' || loc.startsWith('/app?') || loc.startsWith('https://gemini.google.com/app'))) {
        await cancelResponseBody(response);
        const targetUrl = loc.startsWith('/') ? `https://gemini.google.com${loc}` : loc;
        try {
          response = await activeFetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'en-US,en;q=0.9',
              Origin: 'https://gemini.google.com',
              Referer: 'https://gemini.google.com/',
              'User-Agent': CHROME_USER_AGENT,
              'X-Same-Domain': '1',
              Cookie: cred.cookieHeader,
            },
            redirect: 'manual',
            signal,
          });
        } catch (error) {
          if (ctx.isClosed()) throw new GeminiWebError('closed');
          if (options?.signal?.aborted) throw options.signal.reason;
          throw new GeminiWebError('network');
        }
      }
    }

    await validateResponseStatus(response);

    const html = await readBoundedBody(ctx.isClosed, response, 8 * 1024 * 1024, signal);
    const bootstrap = parseBootstrap(html);
    const setCookieHeaders = getSetCookieHeaders(response.headers);
    const nowFn = ctx.now;
    const mergedCookie = mergeSetCookieHeaders(cred.cookieHeader, setCookieHeaders, 'gemini', nowFn());
    return { bootstrap, cookieHeader: mergedCookie };
  } finally {
    cleanup();
  }
}

export async function fetchDiscovery(
  ctx: ClientRequestContext,
  session: WebSession,
  cookieHeader: string,
  options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
): Promise<readonly WebModel[]> {
  const timeoutMs = validateTimeoutMs(options?.timeoutMs, 30_000);
  const activeFetch = ctx.getFetch();
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, options?.signal, ctx.closeSignal);

  try {
    const reqNumber = ctx.nextRequestNumber();
    const wireReq = buildDiscoveryRequest(session, reqNumber);

    let response: Response;
    try {
      response = await activeFetch(wireReq.url, {
        method: wireReq.method,
        headers: {
          ...wireReq.headers,
          Cookie: cookieHeader,
        },
        body: wireReq.body,
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (ctx.isClosed()) throw new GeminiWebError('closed');
      if (options?.signal?.aborted) throw options.signal.reason;
      throw new GeminiWebError('network');
    }

    await validateResponseStatus(response);

    const body = await readBoundedBody(ctx.isClosed, response, 8 * 1024 * 1024, signal);
    const frames = decodeWebFrames(body);
    const models = parseModelCatalog(frames);
    return models;
  } finally {
    cleanup();
  }
}

export async function sendGenerateRequest(
  ctx: ClientRequestContext,
  wireRequest: WebWireRequest,
  effectiveCookieHeader: string,
  options?: WebRequestOptions,
): Promise<WebGeneration> {
  const timeoutMs = validateTimeoutMs(options?.timeoutMs, 300_000);
  const activeFetch = ctx.getFetch();
  const { signal, cleanup } = createTimeoutSignal(timeoutMs, options?.signal, ctx.closeSignal);

  try {
    let response: Response;
    try {
      response = await activeFetch(wireRequest.url, {
        method: wireRequest.method,
        headers: {
          ...wireRequest.headers,
          Cookie: effectiveCookieHeader,
        },
        body: wireRequest.body,
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      if (ctx.isClosed()) throw new GeminiWebError('closed');
      if (options?.signal?.aborted) throw options.signal.reason;
      throw new GeminiWebError('network');
    }

    if (response.status === 401 || response.status === 403) {
      ctx.clearCachedBootstrap();
    }
    await validateResponseStatus(response);

    if (options?.onResponse) {
      const safeHeaders = filterSafeHeaders(response.headers);
      await options.onResponse({ status: response.status, headers: safeHeaders });
      if (ctx.isClosed()) throw new GeminiWebError('closed');
      signal.throwIfAborted();
      options?.signal?.throwIfAborted();
    }

    const bodyText = await readBoundedBody(ctx.isClosed, response, 16 * 1024 * 1024, signal);

    const frames = decodeWebFrames(bodyText);

    if (options?.onFrame) {
      for (const frame of frames) {
        await options.onFrame(frame);
        if (ctx.isClosed()) throw new GeminiWebError('closed');
        signal.throwIfAborted();
        options?.signal?.throwIfAborted();
      }
    }

    const generation = parseGeneration(frames);
    return generation;
  } catch (error) {
    if (ctx.isClosed()) throw new GeminiWebError('closed');
    if (options?.signal?.aborted) throw options.signal.reason;
    if (ctx.closeSignal.aborted) throw new GeminiWebError('closed');
    if (error instanceof GeminiWebError) throw error;
    if (signal.aborted) throw new GeminiWebError('network'); // timeout
    throw error;
  } finally {
    cleanup();
  }
}
