import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
	createAssistantMessageEventStream,
	type AssistantMessage,
	type AssistantMessageEvent,
	type Provider,
	type ToolCall,
} from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { createCodexPool, PROVIDER_ID } from "../extensions/codex-pool/provider.ts";
import { AccountStore } from "../extensions/codex-pool/store.ts";
import { makeCredential, dummyModel, makeContext, sseResponse, collectEvents } from "./helpers/codex-pool.ts";

test("11. P1: Forwarded partial events are isolated snapshots; secrets do not escape to delayed consumers or during persistence contention", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-11-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    const cred = makeCredential("user-p1", "acc-p1");
    await store.add(cred);

    // Inject artificial persistence delay into store.update to test the contention window
    const originalUpdate = store.update.bind(store);
    store.update = async (fn, signal) => {
      return originalUpdate(async (data) => {
        await sleep(80);
        return fn(data);
      }, signal);
    };

    const pool = createCodexPool(store, openaiCodexProvider());

    const secret = "synthetic-secret-token-p1-exposed-98765";
    const secretFetch = async () => sseResponse([
      JSON.stringify({ type: "response.created", response: { id: "resp_p1" } }),
      JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_p1" } }),
      JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: "Meaningful output committed" }),
      JSON.stringify({ type: "error", error: { code: "rate_limit_exceeded", message: `Upstream error leaking: ${secret}` } }),
    ]);

    const capturedEvents: AssistantMessageEvent[] = [];
    let polledLeak: string | undefined;
    let pollInterval: NodeJS.Timeout | undefined;

    const stream = pool.provider.streamSimple(dummyModel, makeContext(), { fetch: secretFetch });

    // Poll the partial objects of already-emitted events during persistence contention
    pollInterval = setInterval(() => {
      for (const ev of capturedEvents) {
        if ("partial" in ev) {
          const errMsg = ev.partial.errorMessage;
          if (typeof errMsg === "string" && errMsg.includes(secret)) {
            polledLeak = errMsg;
          }
        }
      }
    }, 10);

    try {
      for await (const event of stream) {
        capturedEvents.push(event);
      }
    } finally {
      clearInterval(pollInterval);
    }

    // 1. Persistence contention check: secret was NEVER observed on any partial event
    assert.equal(polledLeak, undefined);

    // 2. Event type assertions
    const startEvent = capturedEvents.find((e) => e.type === "start");
    const textStartEvent = capturedEvents.find((e) => e.type === "text_start");
    const textDeltaEvent = capturedEvents.find((e) => e.type === "text_delta");
    const errorEvent = capturedEvents.find((e) => e.type === "error");

    assert.ok(startEvent && "partial" in startEvent);
    assert.ok(textStartEvent && "partial" in textStartEvent);
    assert.ok(textDeltaEvent && "partial" in textDeltaEvent);
    assert.ok(errorEvent && errorEvent.type === "error");

    // 3. Delayed consumer checks: inspect snapshots after completion
    assert.equal(startEvent.partial.errorMessage, undefined);
    assert.equal(textStartEvent.partial.errorMessage, undefined);
    assert.equal(textDeltaEvent.partial.errorMessage, undefined);

    assert.equal(startEvent.partial.provider, PROVIDER_ID);
    assert.equal(textStartEvent.partial.provider, PROVIDER_ID);
    assert.equal(textDeltaEvent.partial.provider, PROVIDER_ID);

    // 4. Distinct object identities (snapshots are isolated from each other)
    assert.notEqual(startEvent.partial, textStartEvent.partial);
    assert.notEqual(textStartEvent.partial, textDeltaEvent.partial);

    // 5. Final error event contains sanitized replay suppression message, not upstream secret
    assert.equal(errorEvent.error.errorMessage, "Codex response interrupted after output; automatic replay suppressed.");
    assert.equal(errorEvent.error.provider, PROVIDER_ID);
    assert.equal(errorEvent.error.errorMessage.includes(secret), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stream snapshots share completed blocks and isolate growing tool arguments", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".codex-snapshots-"));
  try {
    const store = new AccountStore(join(dir, "accounts.json"));
    await store.add(makeCredential("snapshots", "snapshots"));
    for (const method of ["stream", "streamSimple"] as const) {
      const pool = createCodexPool(store);
      const text = "x".repeat(64_000);
      const events = await collectEvents(pool.provider[method](dummyModel, makeContext(), {
        fetch: async () => new Response(new ReadableStream({
          async start(controller) {
            const lines = [
              JSON.stringify({ type: "response.created", response: { id: "resp_snap" } }),
              JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_snap" } }),
              JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: text }),
              JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_snap", content: [{ type: "output_text", text }] } }),
              JSON.stringify({ type: "response.output_item.added", output_index: 1, item: { type: "function_call", id: "fc_snap", call_id: "call_snap", name: "write", arguments: "" } }),
              JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 1, delta: '{"text":"' + text }),
              JSON.stringify({ type: "response.function_call_arguments.delta", output_index: 1, delta: 'tail"}' }),
              JSON.stringify({ type: "error", error: { code: "server_error", message: "secret-snapshot-error" } }),
            ];
            for (const line of lines) {
              controller.enqueue(new TextEncoder().encode(`data: ${line}\n\n`));
              await sleep(5);
            }
            controller.close();
          }
        }), { headers: { "Content-Type": "text/event-stream" } }),
      }));
      const deltas = events.filter((event) => event.type === "toolcall_delta");
      assert.equal(deltas.length, 2);
      assert.equal(deltas[0].partial.content[0], deltas[1].partial.content[0]);
      const first = deltas[0].partial.content[1];
      const second = deltas[1].partial.content[1];
      assert.ok(first.type === "toolCall" && second.type === "toolCall");
      assert.equal(first.arguments.text, text);
      assert.equal(second.arguments.text, text + "tail");
      assert.equal("partialJson" in first, false);
      assert.equal("customInput" in first, false);
      for (const event of events) {
        if ("partial" in event) {
          assert.equal(event.partial.errorMessage, undefined);
          assert.equal(event.partial.diagnostics, undefined);
        }
      }
      assert.equal(JSON.stringify(events).includes("secret-snapshot-error"), false);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stream snapshots isolate nested JSON args from native stream mutation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-nested-"));
  try {
    const store = new AccountStore(join(dir, "accounts.json"));
    await store.add(makeCredential("nested", "nested"));

    const liveArguments = { nested: { query: "initial", tags: ["a"] } };
    const toolBlock: ToolCall = {
      type: "toolCall",
      id: "call_nested",
      name: "search",
      arguments: liveArguments,
    };
    const liveMessage: AssistantMessage = {
      role: "assistant",
      provider: "openai-codex",
      api: "openai-codex",
      model: dummyModel.id,
      timestamp: Date.now(),
      content: [toolBlock],
      stopReason: "pending",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };

    const mockNative: Provider = {
      ...openaiCodexProvider(),
      streamSimple: (_model, _context, _opts) => {
        const stream = createAssistantMessageEventStream();
        void (async () => {
          stream.push({
            type: "toolcall_delta",
            contentIndex: 0,
            delta: "",
            partial: liveMessage,
          });
          // Yield execution so the consumer processes the delta event snapshot
          await sleep(5);
          // Mutate nested JSON arguments on native stream object after emission
          liveArguments.nested.query = "mutated";
          liveArguments.nested.tags.push("b");
          stream.push({
            type: "toolcall_end",
            contentIndex: 0,
            toolCall: toolBlock,
            partial: liveMessage,
          });
          await sleep(5);
          stream.push({
            type: "done",
            reason: "stop",
            message: { ...liveMessage, stopReason: "stop" },
          });
        })();
        return stream;
      },
    };

    const pool = createCodexPool(store, mockNative);
    const events = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext()));
    const deltaEvent = events.find((e) => e.type === "toolcall_delta");
    assert.ok(deltaEvent && "partial" in deltaEvent);
    const snapTool = deltaEvent.partial.content[0];
    assert.ok(snapTool.type === "toolCall");
    const args = snapTool.arguments as { nested: { query: string; tags: string[] } };
    assert.equal(args.nested.query, "initial");
    assert.deepEqual(args.nested.tags, ["a"]);

    const endEvent = events.find((e) => e.type === "toolcall_end");
    assert.ok(endEvent && "toolCall" in endEvent);
    const endTool = endEvent.toolCall as typeof snapTool;
    assert.equal(endTool, endEvent.partial.content[0]);
    const endArgs = endTool.arguments as { nested: { query: string; tags: string[] } };
    assert.equal(endArgs.nested.query, "mutated");
    assert.deepEqual(endArgs.nested.tags, ["a", "b"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
