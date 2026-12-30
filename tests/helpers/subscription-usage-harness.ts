import fs from "node:fs";
import type { TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import subscriptionUsage, {
	antigravityCfg,
	claudeCliCfg,
	codexCfg,
	codexPoolCfg,
	deepseekCfg,
	hmsCfg,
	xingchiapiCfg,
	opencodeCfg,
} from "../../extensions/subscription-usage.ts";

export async function flush() {
	// Drain the scheduler's async cache/read/write continuations without real timers.
	for (let i = 0; i < 60; i++) await Promise.resolve();
}

export function harness(t: TestContext, mode = "bars", codexLbProviders: string[] = [], bus?: ExtensionAPI["events"]) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
	t.mock.method(Math, "random", () => 0.5);
	t.mock.method(console, "error", () => {});
	t.mock.method(fs, "readFileSync", () => JSON.stringify({ mode, codexLbProviders }));
	t.mock.method(fs.promises, "readFile", async () => "{}");
	t.mock.method(fs.promises, "mkdir", async () => undefined);
	t.mock.method(fs.promises, "writeFile", async () => {});
	t.mock.method(fs.promises, "rename", async () => {});
	t.mock.method(fs.promises, "unlink", async () => {});
	let watchListener: (curr: fs.Stats, prev: fs.Stats) => void;
	const watch = t.mock.method(fs, "watchFile", (...args: unknown[]) => {
		watchListener = args.at(-1) as typeof watchListener;
		return {};
	});
	const unwatch = t.mock.method(fs, "unwatchFile", () => {});
	// Every provider is mocked: `/usage refresh` fans out by default, so an
	// unmocked provider would attempt a real network request.
	const fetch = t.mock.method(codexCfg, "fetchUsage", async () => ({ windows: { "5h": 12 } }));
	const providerFetches = {
		"opencode-go": t.mock.method(opencodeCfg, "fetchUsage", async () => ({ windows: { rolling: 5 } })),
		"openai-codex": fetch,
		"codex-pool": t.mock.method(codexPoolCfg, "fetchUsage", async () => ({ windows: { "account 5h": 20 } })),
		antigravity: t.mock.method(antigravityCfg, "fetchUsage", async () => ({ windows: { "gemini-5h": 8 } })),
		"claude-cli": t.mock.method(claudeCliCfg, "fetchUsage", async () => ({ windows: { "5h": 10 } })),
		deepseek: t.mock.method(deepseekCfg, "fetchUsage", async () => ({ windows: { "deepseek-5h": 3 } })),
		hms: t.mock.method(hmsCfg, "fetchUsage", async () => ({ windows: { daily: 25 } })),
		xingchiapi: t.mock.method(xingchiapiCfg, "fetchUsage", async () => ({ windows: {}, balance: { currency: "USD", total: 42 } })),
	};
	const events = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const commands = new Map<string, { handler(args: string, ctx: ExtensionCommandContext): Promise<void> }>();
	const statuses = new Map<string, string | undefined>();
	const ctx = {
		model: { provider: "openai-codex", id: "gpt-5" },
		ui: {
			theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text },
			setStatus: (key: string, text: string | undefined) => statuses.set(key, text),
			notify: () => {},
		},
	} as unknown as ExtensionCommandContext;
	subscriptionUsage({
		events: bus,
		on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => events.set(name, handler),
		registerCommand: (name: string, command: { handler(args: string, ctx: ExtensionCommandContext): Promise<void> }) => commands.set(name, command),
	} as unknown as ExtensionAPI);
	async function event(name: string) {
		await events.get(name)!({}, ctx);
		await flush();
	}
	t.after(async () => { await event("session_shutdown"); });
	return { watch, unwatch, fetch, providerFetches, statuses, ctx, event, commands,
		get watchListener() { return watchListener; },
	};
}
