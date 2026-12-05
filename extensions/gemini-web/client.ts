// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.

import { randomUUID } from 'node:crypto';

import { Agent, fetch as undiciFetch } from 'undici';

import type { CookieCredential, CookieCredentialStore } from './auth.js';
import { AsyncMutex } from './client/mutex.js';
import {
  type ClientRequestContext,
  fetchBootstrap,
  fetchDiscovery,
  rotateCookies,
  sendGenerateRequest,
} from './client/requests.js';
import type { GeminiWebClient, WebClientDependencies, WebRequestOptions } from './client/types.js';
import {
  GeminiWebError,
  buildGenerateRequest,
  getFriendlyModelId,
  validateWebThinkingLevel,
  type WebBootstrap,
  type WebGeneration,
  type WebModel,
  type WebPayload,
  type WebSession,
} from './protocol.js';

export type { GeminiWebClient, WebClientDependencies, WebRequestOptions, WebResponseInfo } from './client/types.js';

type CachedBootstrap = Readonly<{
  revision: string;
  authUser: number;
  bootstrap: WebBootstrap;
  cookieHeader: string;
  cachedAt: number;
}>;

class GeminiWebClientImpl implements GeminiWebClient {
  private readonly store: CookieCredentialStore;
  private readonly deps: WebClientDependencies;
  private closed = false;
  private readonly closeController = new AbortController();
  private readonly setupLock = new AsyncMutex();
  private cachedBootstrap?: CachedBootstrap;
  private generationIdByRevision = new Map<string, string>();
  private requestCounter = 100000;
  private defaultTransport?: {
    fetch: typeof globalThis.fetch;
    destroy: () => Promise<void>;
  };

  constructor(store: CookieCredentialStore, deps: WebClientDependencies = {}) {
    this.store = store;
    this.deps = deps;
  }

  private getEffectiveFetch(optionsFetch?: typeof globalThis.fetch): typeof globalThis.fetch {
    if (optionsFetch) return optionsFetch;
    if (this.deps.fetch) return this.deps.fetch;
    if (!this.defaultTransport) {
      this.defaultTransport = createDefaultFetchTransport();
    }
    return this.defaultTransport.fetch;
  }

  private nextRequestNumber(): number {
    return this.requestCounter++;
  }

  private getGenerationId(revision: string): string {
    let id = this.generationIdByRevision.get(revision);
    if (!id) {
      const uuidFn = this.deps.randomUUID ?? randomUUID;
      id = uuidFn();
      this.generationIdByRevision.set(revision, id);
    }
    return id;
  }

  private cacheBootstrap(
    revision: string,
    authUser: number,
    bootstrap: WebBootstrap,
    cookieHeader: string,
    now: number,
  ): void {
    this.cachedBootstrap = {
      revision,
      authUser,
      bootstrap,
      cookieHeader,
      cachedAt: now,
    };
  }

  private requestContext(optionsFetch?: typeof globalThis.fetch): ClientRequestContext {
    return {
      getFetch: () => this.getEffectiveFetch(optionsFetch),
      closeSignal: this.closeController.signal,
      isClosed: () => this.closed,
      now: () => (this.deps.now ?? Date.now)(),
      nextRequestNumber: () => this.nextRequestNumber(),
      clearCachedBootstrap: () => {
        this.cachedBootstrap = undefined;
      },
    };
  }

  private rotateCookies(
    cred: CookieCredential,
    options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
  ): Promise<string | undefined> {
    return rotateCookies(this.requestContext(options?.fetch), cred, options);
  }

  private doBootstrap(
    cred: CookieCredential,
    options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
  ): Promise<{ bootstrap: WebBootstrap; cookieHeader: string }> {
    return fetchBootstrap(this.requestContext(options?.fetch), cred, options);
  }

  private doDiscovery(
    session: WebSession,
    cookieHeader: string,
    options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>,
  ): Promise<readonly WebModel[]> {
    return fetchDiscovery(this.requestContext(options?.fetch), session, cookieHeader, options);
  }

  private async getOrFetchBootstrap(
    cred: CookieCredential,
    options?: WebRequestOptions,
  ): Promise<{ bootstrap: WebBootstrap; cookieHeader: string }> {
    const nowFn = this.deps.now ?? Date.now;
    const now = nowFn();

    if (
      this.cachedBootstrap &&
      this.cachedBootstrap.revision === cred.revision &&
      this.cachedBootstrap.authUser === cred.authUser &&
      now - this.cachedBootstrap.cachedAt < 10 * 60 * 1000
    ) {
      return {
        bootstrap: this.cachedBootstrap.bootstrap,
        cookieHeader: this.cachedBootstrap.cookieHeader,
      };
    }

    await this.setupLock.acquire(options?.signal, this.closeController.signal);
    try {
      if (this.closed) throw new GeminiWebError('closed');
      const currentNow = nowFn();
      if (
        this.cachedBootstrap &&
        this.cachedBootstrap.revision === cred.revision &&
        this.cachedBootstrap.authUser === cred.authUser &&
        currentNow - this.cachedBootstrap.cachedAt < 10 * 60 * 1000
      ) {
        return {
          bootstrap: this.cachedBootstrap.bootstrap,
          cookieHeader: this.cachedBootstrap.cookieHeader,
        };
      }

      const res = await this.doBootstrap(cred, options);
      this.cacheBootstrap(cred.revision, cred.authUser, res.bootstrap, res.cookieHeader, currentNow);

      if (res.cookieHeader !== cred.cookieHeader) {
        await this.store.update((current) => {
          if (!current || current.revision !== cred.revision || current.authUser !== cred.authUser) {
            return current; // identity changed, do not overwrite replacement
          }
          return {
            ...current,
            cookieHeader: res.cookieHeader,
            updatedAt: currentNow,
          };
        }, options?.signal);
      }

      return res;
    } finally {
      this.setupLock.release();
    }
  }

  async refresh(options?: Pick<WebRequestOptions, 'signal' | 'fetch' | 'timeoutMs'>): Promise<readonly WebModel[]> {
    if (this.closed) {
      throw new GeminiWebError('closed');
    }

    const nowFn = this.deps.now ?? Date.now;
    let resultingModels: readonly WebModel[] = [];

    await this.store.update(async (current) => {
      if (!current) {
        throw new GeminiWebError('credentials');
      }

      const now = nowFn();
      const lastAttempt = current.lastRotationAt ?? current.updatedAt;
      const isDue = now - lastAttempt >= 24 * 60 * 60 * 1000;
      const recentlyAttempted = current.lastRotationAt !== undefined && now - current.lastRotationAt < 10 * 60 * 1000;

      let updatedCred: CookieCredential = { ...current };
      let rotationAttempted = false;

      if (isDue && !recentlyAttempted) {
        rotationAttempted = true;
        updatedCred = {
          ...updatedCred,
          lastRotationAt: now,
        };
        try {
          const rotatedCookie = await this.rotateCookies(updatedCred, options);
          if (rotatedCookie) {
            updatedCred = {
              ...updatedCred,
              cookieHeader: rotatedCookie,
              updatedAt: now,
            };
          }
        } catch {
          // Rotation failure still independently verifies Gemini; rotation 200 alone is insufficient.
        }
      }

      // Persist rotated credentials before bootstrap/discovery so rotated tokens survive failure
      if (rotationAttempted) {
        await this.store.save(updatedCred);
      }

      const bootstrapRes = await this.doBootstrap(updatedCred, options);
      if (bootstrapRes.cookieHeader !== updatedCred.cookieHeader) {
        updatedCred = {
          ...updatedCred,
          cookieHeader: bootstrapRes.cookieHeader,
          updatedAt: now,
        };
        await this.store.save(updatedCred);
      }

      this.cacheBootstrap(
        updatedCred.revision,
        updatedCred.authUser,
        bootstrapRes.bootstrap,
        updatedCred.cookieHeader,
        now,
      );

      const session: WebSession = {
        ...bootstrapRes.bootstrap,
        authUser: updatedCred.authUser,
        generationId: this.getGenerationId(updatedCred.revision),
      };

      const models = await this.doDiscovery(session, updatedCred.cookieHeader, options);
      updatedCred = {
        ...updatedCred,
        models,
        catalogCheckedAt: now,
      };
      resultingModels = models;
      return updatedCred;
    }, options?.signal);

    return resultingModels;
  }

  async generate(modelId: string, payload: WebPayload, options?: WebRequestOptions): Promise<WebGeneration> {
    if (this.closed) {
      throw new GeminiWebError('closed');
    }
    if (typeof payload?.prompt !== 'string') {
      throw new GeminiWebError('protocol');
    }

    const validatedThinking = validateWebThinkingLevel(options?.thinkingLevel);

    const cred = await this.store.read(options?.signal);
    if (!cred) {
      throw new GeminiWebError('credentials');
    }

    let model = cred.models.find((m) => m.id === modelId);
    if (!model) {
      model = cred.models.find((m) => getFriendlyModelId(m, cred.models) === modelId);
    }
    if (!model) {
      throw new GeminiWebError('model');
    }

    const { bootstrap, cookieHeader: effectiveCookieHeader } = await this.getOrFetchBootstrap(cred, options);
    if (this.closed) throw new GeminiWebError('closed');
    options?.signal?.throwIfAborted();

    let effectivePayload: WebPayload = payload;
    if (options?.onPayload) {
      const hookRes = await options.onPayload({ prompt: payload.prompt });
      if (hookRes !== undefined) {
        if (
          typeof hookRes === 'object' &&
          hookRes !== null &&
          'prompt' in hookRes &&
          typeof (hookRes as { prompt: unknown }).prompt === 'string'
        ) {
          effectivePayload = { prompt: (hookRes as { prompt: string }).prompt };
        } else {
          throw new GeminiWebError('protocol');
        }
      }
    }
    if (this.closed) throw new GeminiWebError('closed');
    options?.signal?.throwIfAborted();

    const session: WebSession = {
      ...bootstrap,
      authUser: cred.authUser,
      generationId: this.getGenerationId(cred.revision),
    };

    const uuidFn = this.deps.randomUUID ?? randomUUID;
    const requestId = uuidFn();
    const requestNumber = this.nextRequestNumber();
    const wireRequest = buildGenerateRequest(
      session,
      model,
      effectivePayload,
      requestId,
      requestNumber,
      validatedThinking,
    );

    return sendGenerateRequest(this.requestContext(options?.fetch), wireRequest, effectiveCookieHeader, options);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cachedBootstrap = undefined;
    this.generationIdByRevision.clear();
    this.closeController.abort(new GeminiWebError('closed'));
    if (this.defaultTransport) {
      void this.defaultTransport.destroy().catch(() => {});
      this.defaultTransport = undefined;
    }
  }
}

export function createDefaultFetchTransport(): {
  fetch: typeof globalThis.fetch;
  destroy: () => Promise<void>;
} {
  const agent = new Agent({
    maxHeaderSize: 128 * 1024,
  });

  const customFetch = (input: string | URL | Request, init?: RequestInit) => {
    return undiciFetch(input as any, {
      ...(init as any),
      dispatcher: agent,
    }) as unknown as Promise<Response>;
  };

  return {
    fetch: customFetch as typeof globalThis.fetch,
    destroy: async () => {
      await agent.destroy();
    },
  };
}

export function createGeminiWebClient(
  store: CookieCredentialStore,
  dependencies?: WebClientDependencies,
): GeminiWebClient {
  return new GeminiWebClientImpl(store, dependencies);
}
