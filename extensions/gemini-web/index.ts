import { join } from 'node:path';
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent';
import type { Model, Api, Context, SimpleStreamOptions } from '@earendil-works/pi-ai';
import {
  PROVIDER_ID,
  GEMINI_WEB_API,
  getFriendlyModelId,
  getFriendlyModelName,
  GeminiWebError,
  type WebModel,
} from './protocol.js';
import { CookieCredentialStore } from './auth.js';
import {
  createGeminiWebClient,
  type GeminiWebClient,
  type WebClientDependencies,
} from './client.js';
import { createGeminiWebStream } from './stream.js';
import { registerGeminiWebCommands } from './index/commands.js';

export { PROVIDER_ID, GEMINI_WEB_API };

export function toPiModel(
  webModel: WebModel,
  catalog: readonly WebModel[] = [webModel],
): Model<Api> {
  return {
    id: getFriendlyModelId(webModel, catalog),
    name: getFriendlyModelName(webModel),
    api: GEMINI_WEB_API,
    provider: PROVIDER_ID,
    baseUrl: 'https://gemini.google.com',
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: null,
      max: null,
    },
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 8192,
  };
}


async function registerCompatProvider(
  streamFn: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => ReturnType<ReturnType<typeof createGeminiWebStream>>,
): Promise<void> {
  try {
    const piAi = await import('@earendil-works/pi-ai');
    if (typeof (piAi as Record<string, unknown>).registerApiProvider === 'function') {
      ((piAi as Record<string, unknown>).registerApiProvider as Function)({
        api: GEMINI_WEB_API,
        stream: streamFn,
        streamSimple: streamFn,
      });
      return;
    }
  } catch {
    // ignore
  }

  try {
    const compat = await import('@earendil-works/pi-ai/compat');
    if (typeof compat.registerApiProvider === 'function') {
      compat.registerApiProvider({
        api: GEMINI_WEB_API,
        stream: streamFn,
        streamSimple: streamFn,
      });
      return;
    }
  } catch {
    // ignore
  }
}

export default async function (
  pi: ExtensionAPI,
  injectedStore?: CookieCredentialStore,
  injectedDependencies?: WebClientDependencies,
): Promise<void> {
  const storePath = join(getAgentDir(), 'gemini-web', 'credentials.json');
  const store = injectedStore ?? new CookieCredentialStore(storePath);

  let client: GeminiWebClient | undefined;

  function getClient(): GeminiWebClient {
    if (!client) {
      client = createGeminiWebClient(store, injectedDependencies);
    }
    return client;
  }

  function resetClient(): GeminiWebClient {
    if (client) {
      client.close();
      client = undefined;
    }
    client = createGeminiWebClient(store, injectedDependencies);
    return client;
  }

  const streamSimple = createGeminiWebStream(getClient);
  await registerCompatProvider(streamSimple);

  function registerCurrentProvider(models: readonly WebModel[], hasAuth: boolean): void {
    const piModels = models.map((m) => toPiModel(m, models));
    const providerConfig = {
      name: 'Gemini Web (cookie session; buffered)',
      baseUrl: 'https://gemini.google.com',
      api: GEMINI_WEB_API,
      apiKey: hasAuth ? 'gemini-web-cookie-session' : undefined,
      models: piModels,
      refreshModels: async (context?: {
        force?: boolean;
        allowNetwork?: boolean;
        signal?: AbortSignal;
      }) => {
        if (context?.force && context?.allowNetwork) {
          const refreshed = await getClient().refresh({ signal: context?.signal });
          registerCurrentProvider(refreshed, true);
          return refreshed.map((m) => toPiModel(m, refreshed));
        }
        const current = await store.read(context?.signal);
        const list = current?.models ?? [];
        return list.map((m) => toPiModel(m, list));
      },
      streamSimple,
    };

    pi.registerProvider(
      PROVIDER_ID,
      providerConfig as unknown as Parameters<typeof pi.registerProvider>[1],
    );
  }

  // Hydrate credential-bound cached catalog with safe local read.
  // Never perform network calls on extension startup or during --list-models.
  let initialWebModels: readonly WebModel[] = [];
  let initialHasAuth = false;
  try {
    const cred = await store.read();
    if (cred) {
      initialHasAuth = true;
      if (Array.isArray(cred.models) && cred.models.length > 0) {
        initialWebModels = cred.models;
      }
    }
  } catch {
    // Fail safe on corrupt store; empty availability rather than extension crash
  }

  registerCurrentProvider(initialWebModels, initialHasAuth);

  const activeCommandControllers = new Set<AbortController>();

  async function runCommand(
    ctx: ExtensionCommandContext,
    fn: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    const controller = new AbortController();
    activeCommandControllers.add(controller);

    const onCtxAbort = () => {
      controller.abort(ctx.signal?.reason);
    };
    if (ctx.signal) {
      if (ctx.signal.aborted) onCtxAbort();
      else ctx.signal.addEventListener('abort', onCtxAbort, { once: true });
    }

    try {
      await fn(controller.signal);
    } finally {
      ctx.signal?.removeEventListener('abort', onCtxAbort);
      activeCommandControllers.delete(controller);
    }
  }

  registerGeminiWebCommands(pi, {
    store,
    getClient,
    resetClient,
    closeClient: () => {
      if (client) {
        client.close();
        client = undefined;
      }
    },
    registerCurrentProvider,
    runCommand,
  });

  pi.on('session_shutdown', async () => {
    for (const controller of activeCommandControllers) {
      controller.abort(new GeminiWebError('closed'));
    }
    activeCommandControllers.clear();
    if (client) {
      client.close();
      client = undefined;
    }
  });
}
