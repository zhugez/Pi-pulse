import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	defaultProviderAuthContext,
	isRetryableAssistantError,
	type AssistantMessage,
	type OAuthAuth,
	type Provider,
	type ProviderAuthInteraction,
} from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import codexPoolExtension from "../extensions/codex-pool/index.ts";
import { createCodexPool, PROVIDER_ID } from "../extensions/codex-pool/provider.ts";
import { AccountStore, PoolError } from "../extensions/codex-pool/store.ts";
import { makeCredential, dummyModel } from "./helpers/codex-pool.ts";

const makeErrorMessage = (errorMessage: string): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: "openai-codex",
  provider: PROVIDER_ID,
  model: dummyModel.id,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: "error",
  errorMessage,
  timestamp: Date.now(),
});

test("account commands reject the login alias and retain add and native OAuth", async () => {
  let handler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
  let provider: Provider | undefined;
  codexPoolExtension({
    events: { on: () => () => {}, emit: () => {} },
    on: () => {},
    registerProvider: (registered: Provider) => { provider = registered; },
    registerCommand: (_name: string, command: { handler: typeof handler }) => { handler = command.handler; },
  } as unknown as ExtensionAPI);
  assert.ok(handler);
  assert.equal(provider?.id, PROVIDER_ID);
  assert.equal(typeof provider?.auth.oauth?.login, "function");
  const messages: string[] = [];
  const originalError = console.error;
  console.error = (message: string) => { messages.push(message); };
  try {
    const ctx = { hasUI: false } as ExtensionCommandContext;
    for (const args of ["login", "login extra", "add extra", "unknown"]) {
      await handler(args, ctx);
      assert.equal(messages.pop(), "Usage: /codex-pool.accounts list|add|switch <id>|remove <id>");
    }
    await handler("add", ctx);
    assert.equal(messages.pop(), "Use /login codex-pool in an interactive Pi session to add accounts.");
  } finally {
    console.error = originalError;
  }
});

test("9. Browser-success prompt cancellation versus genuine user cancellation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-9-"));
  try {
    const store = new AccountStore(join(dir, "codex-accounts.json"));

    // Capture interaction handler registered by codexPoolExtension
    let commandHandler: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
    const fakePi = {
      events: { on: () => () => {}, emit: () => {} },
      on: () => {},
      registerProvider: () => {},
      registerCommand: (_name: string, def: { handler: typeof commandHandler }) => {
        commandHandler = def.handler;
      },
    } as unknown as ExtensionAPI;

    codexPoolExtension(fakePi);
    assert.ok(commandHandler);

    // 9A: Browser-success scenario:
    // SDK aborts the manual code prompt (via prompt.signal) when callback succeeds.
    // The prompt must NOT abort parent login flow.
    const manualAbort = new AbortController();
    let loginInterrupted = false;

    const fakeSdkOAuth: OAuthAuth = {
      name: "OpenAI Codex",
      isSubscription: true,
      login: async (interaction: ProviderAuthInteraction) => {
        // SDK spawns manual code prompt
        const promptPromise = interaction.prompt({
          type: "manual_code",
          message: "Enter code",
          signal: manualAbort.signal,
        });

        // Simulate browser callback succeeding: SDK aborts manual prompt
        manualAbort.abort();

        // SDK races callback result with manual prompt
        await Promise.race([
          Promise.resolve(),
          promptPromise,
        ]);

        // Check if parent interaction signal was erroneously aborted
        if (interaction.signal.aborted) {
          loginInterrupted = true;
          throw new Error("Parent login was aborted!");
        }

        return makeCredential("user-oauth-success", "acc-oauth-success");
      },
      refresh: async (c) => c,
      toAuth: async (c) => ({ apiKey: c.access }),
    };

    // Replace native with fakeSdkOAuth
    const customPool = createCodexPool(store, {
      ...openaiCodexProvider(),
      auth: { ...openaiCodexProvider().auth, oauth: fakeSdkOAuth },
    });

    // Run customPool.add with mock interaction
    const ctxSuccess = {
      hasUI: true,
      ui: {
        notify: () => {},
        input: async (_msg: string, _ph?: string, opts?: { signal?: AbortSignal }) => {
          // When signal aborts, UI input returns undefined
          if (opts?.signal?.aborted) return undefined;
          return new Promise<string | undefined>((resolve) => {
            opts?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
          });
        },
        select: async () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    // We can directly test pool.add
    const addedId = await customPool.add({
      signal: new AbortController().signal,
      notify: () => {},
      prompt: async (prompt) => {
        // Simulate index.ts interaction() behavior
        const opts = { signal: prompt.signal };
        const placeholder = prompt.type === "select" ? undefined : prompt.placeholder;
        const val = await ctxSuccess.ui.input(prompt.message, placeholder, opts);
        if (val === undefined) {
          if (prompt.signal?.aborted) {
            return new Promise<string>(() => {});
          }
          throw new PoolError("Codex login cancelled.");
        }
        return val;
      },
    });

    assert.ok(addedId);
    assert.equal(loginInterrupted, false);

    // 9B: Genuine user cancellation scenario:
    // User dismisses/cancels the prompt (prompt.signal is NOT aborted)
    const ctxUserCancel = {
      hasUI: true,
      ui: {
        notify: () => {},
        input: async () => undefined, // User pressed Esc
      },
    } as unknown as ExtensionCommandContext;

    const fakeSdkOAuthCancel: OAuthAuth = {
      name: "OpenAI Codex",
      isSubscription: true,
      login: async (interaction: ProviderAuthInteraction) => {
        await interaction.prompt({
          type: "manual_code",
          message: "Enter code",
        });
        return makeCredential("should-not", "reach-here");
      },
      refresh: async (c) => c,
      toAuth: async (c) => ({ apiKey: c.access }),
    };

    const cancelPool = createCodexPool(store, {
      ...openaiCodexProvider(),
      auth: { ...openaiCodexProvider().auth, oauth: fakeSdkOAuthCancel },
    });

    await assert.rejects(
      cancelPool.add({
        signal: new AbortController().signal,
        notify: () => {},
        prompt: async (prompt) => {
          const placeholder = prompt.type === "select" ? undefined : prompt.placeholder;
          const val = await ctxUserCancel.ui.input(prompt.message, placeholder);
          if (val === undefined) {
            if (prompt.signal?.aborted) return new Promise<string>(() => {});
            throw new PoolError("Codex login cancelled.");
          }
          return val;
        },
      }),
      (err: Error) => err.message === "Codex login cancelled.",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("10. Registration/auth availability and sanitized failures, including Pi retry classification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-10-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);
    const pool = createCodexPool(store, openaiCodexProvider());

    const authInput = {
      ctx: defaultProviderAuthContext(),
      signal: new AbortController().signal,
    };

    // 10A: Auth check reports undefined when pool is empty
    const initialCheck = await pool.provider.auth.apiKey?.check?.(authInput);
    assert.equal(initialCheck, undefined);

    // After adding an account, auth check reports configured
    await store.add(makeCredential("user-reg", "acc-reg"));
    const populatedCheck = await pool.provider.auth.apiKey?.check?.(authInput);
    assert.deepEqual(populatedCheck, { source: "Codex pool", type: "oauth" });

    const resolveAuth = await pool.provider.auth.apiKey?.resolve?.(authInput);
    assert.deepEqual(resolveAuth, { auth: { apiKey: "codex-pool-managed" }, source: "OAuth" });

    // Models registration
    const models = pool.provider.getModels();
    assert.ok(models.length > 0);
    assert.equal(models[0].provider, PROVIDER_ID);

    // 10B: Retry classification with isRetryableAssistantError
    assert.equal(isRetryableAssistantError(makeErrorMessage(
      "Codex pool exhausted: accounts need login or are cooling down. Use /codex-pool.accounts list.",
    )), false);

    assert.equal(isRetryableAssistantError(makeErrorMessage(
      "Codex pool exhausted: accounts need login or are cooling down (earliest reset in ~45s). Use /codex-pool.accounts list.",
    )), false);

    assert.equal(isRetryableAssistantError(makeErrorMessage(
      "Codex response interrupted after output; automatic replay suppressed.",
    )), false);

    assert.equal(isRetryableAssistantError(makeErrorMessage(
      "Codex request failed; no account replay performed.",
    )), false);

    assert.equal(isRetryableAssistantError(makeErrorMessage(
      "context_length_exceeded",
    )), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
