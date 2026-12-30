import assert from "node:assert/strict";
import { ACP_AUTH_SENTINEL } from "../extensions/antigravity/acp/index.ts";
import registerImage from "../extensions/antigravity/features/generate-image.ts";
import registerSearch from "../extensions/antigravity/features/google-search.ts";
import register from "../extensions/antigravity/index.ts";

type RegisteredConfig = {
  apiKey?: string;
  oauth?: { isSubscription?: boolean };
  models?: Array<{ id: string; sideTurnCache?: string }>;
  refreshModels?: (context: unknown) => Promise<Array<{ id: string }>>;
};

let registered: { id: string; config: RegisteredConfig } | undefined;
const commands: string[] = [];
const tools: string[] = [];
let onStart:
  | ((
      event: unknown,
      ctx: { hasUI: boolean; model?: { provider: string }; modelRegistry: { refresh: () => Promise<void> } },
    ) => Promise<void>)
  | undefined;

const pi = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === "on") {
        return (event: string, handler: typeof onStart) => {
          if (event === "session_start") onStart = handler;
        };
      }
      if (prop === "registerProvider") {
        return (id: string, config: RegisteredConfig) => {
          registered = { id, config };
        };
      }
      if (prop === "registerCommand") {
        return (name: string) => {
          commands.push(name);
        };
      }
      if (prop === "registerTool") {
        return (tool: { name: string }) => {
          tools.push(tool.name);
        };
      }
      return () => undefined;
    },
  },
);
const api = pi as Parameters<typeof register>[0];
process.env.ANTIGRAVITY_ACP_BIN = "/bin/false";
register(api);
registerSearch(api);
registerImage(api);

assert.equal(registered?.id, "antigravity-pool");
assert.equal(
  registered?.config.apiKey,
  ACP_AUTH_SENTINEL,
  "Antigravity provider is strictly configured for ACP transport",
);
assert.equal(
  registered?.config.oauth?.isSubscription,
  true,
  "Antigravity OAuth is marked subscription-backed so Pi shows the (sub) marker",
);
const registeredModels = registered?.config.models ?? [];
assert.ok(registeredModels.length > 0, "Antigravity registers a model catalog");
assert.deepEqual(
  registeredModels.filter((model) => model.sideTurnCache !== "never"),
  [],
  "Every model declares sideTurnCache: never so hosts keep forked side turns off the shared ACP session",
);
assert.deepEqual(
  commands.sort(),
  [
    "antigravity.acp",
    "antigravity.doctor",
    "antigravity.image",
    "antigravity.models",
    "antigravity.refresh",
    "antigravity.search",
    "antigravity.usage",
  ],
  "all ACP commands are registered",
);
assert.deepEqual(
  tools.sort(),
  ["generate_image", "google_search"],
  "all ACP/ban-free model-facing tools are registered",
);


// Interactive startup returns while discovery is pending; headless waits for it.
const offline = process.env.PI_OFFLINE;
delete process.env.PI_OFFLINE;
try {
  assert.ok(onStart, "session_start handler registered");
  for (const hasUI of [true, false]) {
    let release!: () => void;
    let finished = false;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = onStart({}, { hasUI, model: { provider: "antigravity-pool" }, modelRegistry: { refresh: () => pending } }).then(() => {
      finished = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(finished, hasUI);
    release();
    await started;
  }
  await onStart(
    {},
    { hasUI: true, model: { provider: "antigravity-pool" }, modelRegistry: { refresh: () => Promise.reject(new Error("offline")) } },
  );
  await new Promise((resolve) => setImmediate(resolve));

  // Sessions on another provider must not spawn agy.
  await onStart(
    {},
    { hasUI: false, model: { provider: "openai" }, modelRegistry: { refresh: () => assert.fail("refreshed") } },
  );

  // A recent catalog is reused; an old, forced or pre-agy catalog asks agy again (here: a failing binary).
  const refresh = registered?.config.refreshModels;
  assert.ok(refresh);
  const stored = (baseUrl: string, checkedAt: number) => ({ checkedAt, models: [{ id: "stored", baseUrl }] });
  const agyUrl = "https://antigravity.google";
  const reused = await refresh({ allowNetwork: true, stored: stored(agyUrl, Date.now()) });
  assert.deepEqual(reused.map((model) => model.id), ["stored"]);
  await assert.rejects(refresh({ allowNetwork: true, stored: stored(agyUrl, 1) }));
  await assert.rejects(refresh({ allowNetwork: true, force: true, stored: stored(agyUrl, Date.now()) }));
  await assert.rejects(refresh({ allowNetwork: true, stored: stored("https://daily-cloudcode-pa.googleapis.com", Date.now()) }));
} finally {
  delete process.env.ANTIGRAVITY_ACP_BIN;
  if (offline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = offline;
}
