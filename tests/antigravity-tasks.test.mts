import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  executeAcpSearch,
  generateAcpImage,
  parseImageCommandArgs,
  parseSearchCommandArgs,
} from "../extensions/antigravity/acp/index.ts";

// 1x1 valid PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
  "base64",
);

const scratch = mkdtempSync(join(tmpdir(), "pi-agy-features-"));
try {
  // 1. CLI argument parsers
  assert.deepEqual(parseSearchCommandArgs('--thinking --url https://nodejs.org "node release"'), {
    query: "node release",
    urls: ["https://nodejs.org"],
    thinking: true,
  });
  assert.deepEqual(parseImageCommandArgs('--ratio 16:9 --path out/hero.png "a red square"'), {
    prompt: "a red square",
    aspectRatio: "16:9",
    path: "out/hero.png",
  });

  // 2. Scoped ACP search: approves `search_web`, denies `run_command`
  const SEARCH_SERVER = `
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let pending = null;
const results = {};
process.stdin.on("data", (d) => {
  buf += d.toString("utf8");
  const lines = buf.split("\\n");
  buf = lines.pop() || "";
  for (const l of lines) {
    if (!l.trim()) continue;
    const m = JSON.parse(l);
    if (m.method === "initialize") {
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
    } else if (m.method === "session/new") {
      send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s-search", configOptions: [] } });
    } else if (m.method === "session/close") {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    } else if (m.method === "session/prompt") {
      pending = { id: m.id, sid: m.params.sessionId };
      send({
        jsonrpc: "2.0", id: "p-search", method: "session/request_permission",
        params: { sessionId: pending.sid, toolCall: { name: "search_web" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] },
      });
      send({
        jsonrpc: "2.0", id: "p-shell", method: "session/request_permission",
        params: { sessionId: pending.sid, toolCall: { name: "run_command" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] },
      });
    } else if (m.id === "p-search" || m.id === "p-shell") {
      results[m.id] = m.result?.outcome?.outcome;
      if (results["p-search"] && results["p-shell"] && pending) {
        send({
          jsonrpc: "2.0", method: "session/update",
          params: {
            sessionId: pending.sid,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "search=" + results["p-search"] + ",shell=" + results["p-shell"] } },
          },
        });
        send({ jsonrpc: "2.0", id: pending.id, result: { stopReason: "end_turn" } });
      }
    }
  }
});
`;
  const searchRes = await executeAcpSearch({
    query: "node.js",
    cwd: scratch,
    clientOptions: { binary: process.execPath, args: ["-e", SEARCH_SERVER] },
  });
  assert.equal(searchRes, "search=selected,shell=cancelled");

  // 3. Scoped ACP image generation: approves image-generator, copies PNG into project, rejects traversal
  const generatedTemp = join(scratch, "brain-output.png");
  writeFileSync(generatedTemp, TINY_PNG);
  const IMAGE_SERVER = `
let buf = "";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let pending = null;
process.stdin.on("data", (d) => {
  buf += d.toString("utf8");
  const lines = buf.split("\\n");
  buf = lines.pop() || "";
  for (const l of lines) {
    if (!l.trim()) continue;
    const m = JSON.parse(l);
    if (m.method === "initialize") {
      send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
    } else if (m.method === "session/new") {
      send({ jsonrpc: "2.0", id: m.id, result: { sessionId: "s-img", configOptions: [] } });
    } else if (m.method === "session/close") {
      send({ jsonrpc: "2.0", id: m.id, result: {} });
    } else if (m.method === "session/prompt") {
      pending = { id: m.id, sid: m.params.sessionId };
      send({
        jsonrpc: "2.0", id: "p-img", method: "session/request_permission",
        params: { sessionId: pending.sid, toolCall: { name: "generate_image" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] },
      });
    } else if (m.id === "p-img" && pending) {
      send({
        jsonrpc: "2.0", method: "session/update",
        params: {
          sessionId: pending.sid,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Generated at " + ${JSON.stringify(generatedTemp)} } },
        },
      });
      send({ jsonrpc: "2.0", id: pending.id, result: { stopReason: "end_turn" } });
    }
  }
});
`;
  const imgRes = await generateAcpImage({
    prompt: "a tiny pixel",
    cwd: scratch,
    path: "assets/out.png",
    aspectRatio: "1:1",
    clientOptions: { binary: process.execPath, args: ["-e", IMAGE_SERVER] },
  });
  assert.equal(imgRes.mimeType, "image/png");
  assert.ok(imgRes.savedPath.endsWith("assets/out.png"));
  assert.deepEqual(readFileSync(imgRes.savedPath), TINY_PNG);

  await assert.rejects(
    generateAcpImage({
      prompt: "escape",
      cwd: scratch,
      path: "../escape.png",
      clientOptions: { binary: process.execPath, args: ["-e", IMAGE_SERVER] },
    }),
    /inside the working directory/i,
  );

} finally {
  rmSync(scratch, { recursive: true, force: true });
}

