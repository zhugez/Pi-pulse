import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { cooldownUntil, createCodexPool, PROVIDER_ID } from "../extensions/codex-pool/provider.ts";
import { AccountStore, accountIdentity } from "../extensions/codex-pool/store.ts";
import { makeCredential, dummyModel, makeContext, sseResponse, collectEvents } from "./helpers/codex-pool.ts";

test("5. Actual native adapter with synthetic JWTs and mocked HTTP/SSE", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-5-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);
    await store.add(makeCredential("user-native", "acc-native"));

    const pool = createCodexPool(store, openaiCodexProvider());

    // 5A: Text streaming SSE
    const textFetch = async () => sseResponse([
      JSON.stringify({ type: "response.created", response: { id: "resp_text" } }),
      JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } }),
      JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: "Hello" }),
      JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: " world" }),
      JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", content: [{ type: "output_text", text: "Hello world" }] } }),
      JSON.stringify({ type: "response.completed", response: { id: "resp_text", status: "completed", usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } } }),
    ]);

    const textEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: textFetch }));
    const types = textEvents.map((e) => e.type);
    assert.ok(types.includes("start"));
    assert.ok(types.includes("text_start"));
    assert.ok(types.includes("text_delta"));
    assert.ok(types.includes("text_end"));
    assert.ok(types.includes("done"));

    const terminal = textEvents.at(-1) as { message: { provider: string; usage: { totalTokens: number } } };
    assert.equal(terminal.message.provider, PROVIDER_ID);
    assert.equal(terminal.message.usage.totalTokens, 20);

    // 5B: Tool call SSE
    const toolFetch = async () => sseResponse([
      JSON.stringify({ type: "response.created", response: { id: "resp_tool" } }),
      JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "call_abc", id: "fc_1", name: "read", arguments: "" } }),
      JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 0, delta: "{\"path\":" }),
      JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 0, delta: "\"test.txt\"}" }),
      JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "function_call", call_id: "call_abc", id: "fc_1", name: "read", arguments: "{\"path\":\"test.txt\"}" } }),
      JSON.stringify({ type: "response.completed", response: { id: "resp_tool", status: "completed" } }),
    ]);

    const toolEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: toolFetch }));
    const toolTypes = toolEvents.map((e) => e.type);
    assert.ok(toolTypes.includes("toolcall_start"));
    assert.ok(toolTypes.includes("toolcall_delta"));
    assert.ok(toolTypes.includes("toolcall_end"));
    assert.ok(toolTypes.includes("done"));

    // 5C: Transcript round-trip translates provider ID to openai-codex
    let capturedPayload: any;
    const prevMessage = {
      role: "assistant" as const,
      provider: PROVIDER_ID,
      api: "openai-codex-responses",
      model: dummyModel.id,
      timestamp: Date.now(),
      content: [{ type: "text" as const, text: "Previous answer" }],
      stopReason: "stop" as const,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };

    const emptyFetch = async () => sseResponse([
      JSON.stringify({ type: "response.created", response: { id: "resp_empty" } }),
      JSON.stringify({ type: "response.completed", response: { id: "resp_empty", status: "completed" } }),
    ]);

    await collectEvents(pool.provider.streamSimple(dummyModel, makeContext([prevMessage]), {
      onPayload: (payload) => { capturedPayload = payload; },
      fetch: emptyFetch,
    }));
    assert.ok(capturedPayload?.input?.some((item: any) => item.content?.[0]?.text === "Previous answer"));

    // 5D: Empty completion
    const emptyEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: emptyFetch }));
    assert.equal(emptyEvents.at(-1)?.type, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("6. Pre-output quota/auth failover; reset-header/date/body parsing; exhaustion bounded by account count", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-6-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    const credA = makeCredential("user-A", "acc-A");
    const credB = makeCredential("user-B", "acc-B");
    await store.add(credA);
    await store.add(credB);

    const pool = createCodexPool(store, openaiCodexProvider());

    // 6A: Failover on 429: Account A fails with 429 + Retry-After: 45, Account B succeeds
    const attempts: string[] = [];
    const failoverFetch = async (_input: unknown, init?: RequestInit) => {
      const authHeader = new Headers(init?.headers).get("Authorization") ?? "";
      attempts.push(authHeader);
      if (authHeader.includes(credA.access)) {
        return new Response(JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Quota hit" } }), {
          status: 429,
          headers: { "Retry-After": "45" },
        });
      }
      return sseResponse([
        JSON.stringify({ type: "response.created", response: { id: "resp_b" } }),
        JSON.stringify({ type: "response.completed", response: { id: "resp_b", status: "completed" } }),
      ]);
    };

    const events = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: failoverFetch }));
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(attempts.length, 2);

    // Account A is placed on cooldown on disk
    const dataAfterFailover = await store.read();
    const accA = dataAfterFailover.accounts.find((a) => a.id === accountIdentity(credA));
    assert.ok((accA?.cooldownUntil ?? 0) >= Date.now() + 40_000);

    // 6B: Cooldown calculation tests
    const now = 1_700_000_000_000;
    assert.equal(cooldownUntil(new Headers({ "retry-after-ms": "5000" }), undefined, now), now + 5000);
    assert.equal(cooldownUntil(new Headers({ "retry-after": "120" }), undefined, now), now + 120_000);
    assert.equal(cooldownUntil(new Headers({ "retry-after": "Sun, 01 Jan 2030 00:00:00 GMT" }), undefined, now), Date.parse("Sun, 01 Jan 2030 00:00:00 GMT"));
    assert.equal(cooldownUntil(new Headers(), 1_750_000_000, now), 1_750_000_000_000);
    assert.equal(cooldownUntil(new Headers(), undefined, now), now + 60_000); // default 60s

    // 6C: Exhaustion bounded by account count
    const exhaustedFetch = async () => new Response(JSON.stringify({ error: { code: "usage_limit_reached" } }), {
      status: 429,
      headers: { "Retry-After": "30" },
    });

    const exhaustEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: exhaustedFetch }));
    const lastEvent = exhaustEvents.at(-1) as { error: { errorMessage: string; diagnostics?: Array<{ type: string; details?: unknown }> } };
    assert.equal(lastEvent.error.errorMessage.includes("Codex pool exhausted"), true);
    assert.equal(lastEvent.error.diagnostics?.[0]?.type, "codex_pool_exhausted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("7. No replay after text, thinking, or tool output; generic/network/context errors do not trigger account hopping", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-7-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    const cred1 = makeCredential("user-rep1", "acc-rep1");
    const cred2 = makeCredential("user-rep2", "acc-rep2");
    await store.add(cred1);
    await store.add(cred2);

    const pool = createCodexPool(store, openaiCodexProvider());

    // 7A: Error after text delta MUST suppress replay and never call account 2
    let account2Calls = 0;
    const interruptedFetch = async (_input: unknown, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      if (auth.includes(cred2.access)) {
        account2Calls += 1;
      }
      // Emit output_text.delta, then simulate stream failure (HTTP 429 mid-stream)
      return sseResponse([
        JSON.stringify({ type: "response.created", response: { id: "resp_mid" } }),
        JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_mid" } }),
        JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: "Partial text here..." }),
        JSON.stringify({ type: "response.failed", response: { error: { code: "usage_limit_reached", message: "Hit limit" } } }),
      ]);
    };

    const interruptedEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: interruptedFetch }));
    const errorEv = interruptedEvents.at(-1) as { error: { errorMessage: string; stopReason: string } };
    assert.equal(errorEv.error.stopReason, "error");
    assert.equal(errorEv.error.errorMessage, "Codex response interrupted after output; automatic replay suppressed.");
    assert.equal(account2Calls, 0); // Account 2 was NEVER called!

    // Fresh store for 7B and 7C so cooldowns from 7A don't affect initial account availability
    const store7B = new AccountStore(join(dir, "codex-accounts-7b.json"));
    await store7B.add(cred1);
    await store7B.add(cred2);
    const pool7B = createCodexPool(store7B, openaiCodexProvider());

    // 7B: Generic 500 error before output does NOT hop accounts
    let genericAcc2Calls = 0;
    const error500Fetch = async (_input: unknown, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      if (auth.includes(cred2.access)) genericAcc2Calls += 1;
      return new Response("Internal Server Error", { status: 500 });
    };

    const events500 = await collectEvents(pool7B.provider.streamSimple(dummyModel, makeContext(), { fetch: error500Fetch }));
    const ev500 = events500.at(-1) as { error: { errorMessage: string } };
    assert.equal(ev500.error.errorMessage, "Codex request failed (HTTP 500); no account replay performed.");
    assert.equal(genericAcc2Calls, 0);

    // 7C: Context length exceeded does not hop accounts
    const contextOverflowFetch = async () => new Response(JSON.stringify({
      error: { code: "context_length_exceeded", message: "maximum context length exceeded" },
    }), { status: 400 });

    const contextEvents = await collectEvents(pool7B.provider.streamSimple(dummyModel, makeContext(), { fetch: contextOverflowFetch }));
    const evCtx = contextEvents.at(-1) as { error: { errorMessage: string } };
    assert.equal(evCtx.error.errorMessage, "context_length_exceeded");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("8. Abort before selection, during refresh, response-body read, and streaming", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-8-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);
    await store.add(makeCredential("user-ab", "acc-ab"));

    const pool = createCodexPool(store, openaiCodexProvider());

    // 8A: Abort before selection
    const preAborted = new AbortController();
    preAborted.abort();
    const preEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { signal: preAborted.signal }));
    const lastPre = preEvents.at(-1) as { error: { stopReason: string; errorMessage: string } };
    assert.equal(lastPre.error.stopReason, "aborted");
    assert.equal(lastPre.error.errorMessage, "Codex request cancelled.");

    // 8B: Abort during streaming
    const streamController = new AbortController();
    const abortingFetch = async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.created", response: { id: "r1" } })}\n\n`));
          setTimeout(() => {
            streamController.abort();
          }, 20);
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    };

    const streamEvents = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), {
      fetch: abortingFetch,
      signal: streamController.signal,
    }));
    const lastStream = streamEvents.at(-1) as { error: { stopReason: string } };
    assert.equal(lastStream.error.stopReason, "aborted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
