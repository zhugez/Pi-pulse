import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { createCodexPool } from "../extensions/codex-pool/provider.ts";
import { AccountStore, accountIdentity } from "../extensions/codex-pool/store.ts";
import { makeCredential, dummyModel, makeContext, sseResponse, collectEvents } from "./helpers/codex-pool.ts";

test("concurrent quota responses cannot shorten a credential cooldown", async () => {
  const dir = await mkdtemp(join(process.cwd(), ".codex-cooldown-"));
  try {
    const store = new AccountStore(join(dir, "accounts.json"));
    await store.add(makeCredential("concurrent", "cooldown"));
    const pool = createCodexPool(store);
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const short = collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), {
      fetch: async () => {
        entered();
        await released;
        return new Response("{}", { status: 429, headers: { "retry-after": "1" } });
      },
    }));
    await started;
    await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), {
      fetch: async () => new Response("{}", { status: 429, headers: { "retry-after": "3600" } }),
    }));
    const deadline = (await store.read()).accounts[0].cooldownUntil!;
    release();
    const events = await short;
    assert.equal((await store.read()).accounts[0].cooldownUntil, deadline);
    const last = events.at(-1);
    assert.ok(last?.type === "error");
    assert.match(last.error.errorMessage!, /~60m/);
    let calls = 0;
    await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), {
      fetch: async () => { calls++; return new Response("{}", { status: 500 }); },
    }));
    assert.equal(calls, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("12. P2: Multiline SSE quota error triggers failover and cooldown on SDK 0.87.1 streamSimple", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-12-"));
  try {
    const storePath = join(dir, "codex-accounts.json");
    const store = new AccountStore(storePath);

    const credA = makeCredential("user-p2-A", "acc-p2-A");
    const credB = makeCredential("user-p2-B", "acc-p2-B");
    await store.add(credA);
    await store.add(credB);

    const pool = createCodexPool(store, openaiCodexProvider());

    const attempts: string[] = [];
    const resetsAtUnix = 1_850_000_000;

    // Multiline SSE event with multiple data: lines (pretty-printed JSON) and CRLF line endings
    const multilineSSE = [
      "data: {",
      'data:   "type": "response.failed",',
      'data:   "response": {',
      'data:     "error": {',
      'data:       "code": "rate_limit_exceeded",',
      'data:       "message": "The quota has been exceeded for this account",',
      `data:       "resets_at": ${resetsAtUnix}`,
      "data:     }",
      "data:   }",
      "data: }",
      "",
      "",
    ].join("\r\n");

    const multiFetch = async (_input: unknown, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      attempts.push(auth);

      if (auth.includes(credA.access)) {
        // Return 200 with multiline SSE delivered in chunked streams
        const chunks = [
          multilineSSE.slice(0, 35),
          multilineSSE.slice(35, 90),
          multilineSSE.slice(90),
        ];
        const stream = new ReadableStream({
          async start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(new TextEncoder().encode(chunk));
              await sleep(5);
            }
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      // Account B succeeds
      return sseResponse([
        JSON.stringify({ type: "response.created", response: { id: "resp_p2_b" } }),
        JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_p2_b" } }),
        JSON.stringify({ type: "response.output_text.delta", output_index: 0, delta: "Account B answered successfully" }),
        JSON.stringify({ type: "response.completed", response: { id: "resp_p2_b", status: "completed" } }),
      ]);
    };

    // Use streamSimple directly (on SDK 0.87.1 this exercises the tap without onProviderStreamEvent)
    const events = await collectEvents(pool.provider.streamSimple(dummyModel, makeContext(), { fetch: multiFetch }));

    // Request must failover to Account B and succeed with done
    assert.equal(events.at(-1)?.type, "done");
    assert.equal(attempts.length, 2);

    // Account A was placed on cooldown on disk using the resets_at timestamp from the multiline SSE frame
    const dataOnDisk = await store.read();
    const accA = dataOnDisk.accounts.find((a) => a.id === accountIdentity(credA));
    assert.ok(accA);
    assert.equal(accA.cooldownUntil, resetsAtUnix * 1000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
