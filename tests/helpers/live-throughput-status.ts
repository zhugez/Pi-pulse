import assert from "node:assert/strict";
import fs from "node:fs";
import type { TestContext } from "node:test";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import liveThroughput from "../../extensions/live-throughput-status.ts";

export const START = 1_800_000_000_000;

export const STATUS_KEY = "live-throughput";

/** Mock timers are per test, but a few tests build more than one harness. */
export const timersReady = new WeakSet<TestContext>();

export interface HarnessOptions {
	prefs?: unknown;
	/** Raw prefs file body; used to exercise malformed JSON. */
	rawPrefs?: string;
	hasUI?: boolean;
}

/**
 * Harness around the extension's registered events and command. Time is
 * mocked so the rate arithmetic is asserted against exact values, and fs is
 * mocked so prefs never touch the real ~/.pi/agent directory.
 */
export function harness(t: TestContext, options: HarnessOptions = {}) {
	if (timersReady.has(t)) {
		// A second harness in the same test rewinds and reuses the mocked clock.
		t.mock.timers.setTime(START);
	} else {
		t.mock.timers.enable({ apis: ["Date"], now: START });
		timersReady.add(t);
	}
	t.mock.method(console, "error", () => {});
	t.mock.method(
		fs,
		"readFileSync",
		() => options.rawPrefs ?? JSON.stringify(options.prefs ?? { mode: "on" }),
	);
	t.mock.method(fs.promises, "mkdir", async () => undefined);
	const prefWrites: Array<{ path: unknown; data: unknown }> = [];
	t.mock.method(fs.promises, "writeFile", async (filePath: unknown, data: unknown) => {
		prefWrites.push({ path: filePath, data });
	});

	const statuses = new Map<string, string | undefined>();
	const notifications: Array<{ text: string; level: string | undefined }> = [];
	const events = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const commands = new Map<
		string,
		{ handler(args: string, ctx: ExtensionCommandContext): Promise<void> }
	>();

	const ctx = {
		mode: "tui",
		hasUI: options.hasUI ?? true,
		model: { provider: "local-llm", id: "qwen3-32b" },
		ui: {
			theme: { fg: (_color: string, text: string) => text },
			setStatus: (key: string, text: string | undefined) => {
				statuses.set(key, text);
			},
			notify: (text: string, level?: string) => {
				notifications.push({ text, level });
			},
		},
	} as unknown as ExtensionCommandContext;

	liveThroughput({
		on: (
			name: string,
			handler: (event: unknown, ctx: ExtensionContext) => unknown,
		) => events.set(name, handler),
		registerCommand: (
			name: string,
			command: { handler(args: string, ctx: ExtensionCommandContext): Promise<void> },
		) => commands.set(name, command),
	} as unknown as ExtensionAPI);

	return {
		ctx,
		statuses,
		notifications,
		prefWrites,
		async fire(name: string, event: unknown = {}): Promise<void> {
			const handler = events.get(name);
			assert.ok(handler, `no handler registered for ${name}`);
			await handler(event, ctx);
		},
		async command(args: string): Promise<void> {
			const entry = commands.get("throughput");
			assert.ok(entry, "throughput command not registered");
			await entry.handler(args, ctx);
		},
		/** Footer rate without its styled badge, so assertions stay readable. */
		text(): string | undefined {
			const raw = statuses.get(STATUS_KEY);
			return raw === undefined ? undefined : raw.replace("󱐋 tps: ", "");
		},
		lastNotification(): { text: string; level: string | undefined } {
			const last = notifications.at(-1);
			assert.ok(last, "no notification recorded");
			return last;
		},
	};
}

export type Harness = ReturnType<typeof harness>;

export const assistant = { role: "assistant" };

/**
 * The footer carries exactly one short value — the rate — so every rendered
 * line must match this shape. Returns the text for further assertions.
 */
export function assertRateOnly(text: string | undefined): string {
	assert.ok(text !== undefined, "expected a footer line");
	assert.match(text, /^~?\d+\.\d tok\/s$/);
	return text;
}

/** Open a turn: provider request hook, then the assistant message start. */
export async function beginTurn(h: Harness): Promise<void> {
	await h.fire("before_provider_request", { payload: {} });
	await h.fire("message_start", { message: assistant });
}

export async function sendDelta(
	h: Harness,
	chars: number,
	type = "text_delta",
): Promise<void> {
	await h.fire("message_update", {
		message: assistant,
		assistantMessageEvent: { type, delta: "x".repeat(chars) },
	});
}

export async function endTurn(h: Harness, usage: unknown): Promise<void> {
	await h.fire("message_end", { message: { ...assistant, usage } });
}

/**
 * One assistant turn: 400 chars at t+1.24s (the TTFT), then 400 more a second
 * later — a 1.0s decode window carrying 200 estimated tokens.
 */
export async function streamTurn(
	h: Harness,
	t: TestContext,
	usage: unknown = {},
): Promise<void> {
	await beginTurn(h);
	t.mock.timers.tick(1_240);
	await sendDelta(h, 400);
	t.mock.timers.tick(1_000);
	await sendDelta(h, 400);
	await endTurn(h, usage);
}
