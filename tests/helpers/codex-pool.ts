import {
	normalizeContext,
	type AssistantMessageEvent,
	type Message,
	type OAuthCredential,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { PROVIDER_ID } from "../../extensions/codex-pool/provider.ts";

export function fakeJwt(sub: string, accountId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    sub,
    "https://api.openai.com/auth": { chatgpt_account_id: accountId },
  })).toString("base64url");
  return `${header}.${payload}.sig`;
}

export function makeCredential(sub: string, accountId: string, refresh = "ref-1", expires = Date.now() + 3_600_000): OAuthCredential {
  return {
    type: "oauth",
    access: fakeJwt(sub, accountId),
    refresh,
    expires,
    accountId,
  };
}

export const dummyModel = {
  ...openaiCodexProvider().getModels()[0],
  provider: PROVIDER_ID,
};

export const makeContext = (messages: Message[] = []): TranscriptContext => normalizeContext({ messages });

export function sseResponse(events: string[]): Response {
  const body = events.map((e) => `data: ${e}\n\n`).join("");
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

export async function collectEvents(stream: AsyncIterable<AssistantMessageEvent>): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
}
