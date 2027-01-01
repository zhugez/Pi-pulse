import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { execExom, resolveVaultRoot } from "../extensions/exomind/index.js";
import registerExoMind from "../extensions/exomind/index.js";

test("exomind: resolveVaultRoot resolves Yasna-Memory or environment path", () => {
  const root = resolveVaultRoot();
  assert.ok(root);
  assert.match(root, /Yasna-Memory/);
});

test('exomind: execExom runs exom from PATH and reports a missing binary', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-exomind-'));
  const originalPath = process.env.PATH;
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PATH = dir;

  const missing = await execExom(['--version']);
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /ENOENT/);
  writeFileSync(
    join(dir, 'exom'),
    '#!/bin/sh\n[ "$#" -eq 1 ] && [ "$1" = --version ] || exit 64\nprintf "exom fixture\\n"\n',
    { mode: 0o755 },
  );
  assert.deepEqual(await execExom(['--version']), { exitCode: 0, stdout: 'exom fixture\n', stderr: '' });
  writeFileSync(join(dir, 'exom'), '#!/bin/sh\nprintf failed >&2\nexit 7\n', { mode: 0o755 });
  assert.deepEqual(await execExom(['--version']), { exitCode: 7, stdout: '', stderr: 'failed' });
  writeFileSync(join(dir, 'exom'), '#!/bin/sh\nprintf partial\nprintf diagnostic >&2\nkill -TERM $$\n', { mode: 0o755 });
  assert.deepEqual(await execExom(['--version']), { exitCode: 1, stdout: 'partial', stderr: 'diagnostic\nexom terminated by SIGTERM' });
  const tools = new Map<string, any>();
  registerExoMind({ registerTool: (def: any) => tools.set(def.name, def), registerCommand: () => {}, on: () => {} } as any);
  const capture = await tools.get('exom_capture').execute('synthetic', { input: 'synthetic' });
  assert.equal(capture.details.ok, false);
  assert.match(capture.content[0].text, /SIGTERM/);
});

test("exomind: both capture paths rebuild the index, and a failed rebuild still reports the saved note", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-exomind-"));
  const saved = { PATH: process.env.PATH, EXOMIND_NOTES_ROOT: process.env.EXOMIND_NOTES_ROOT };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.PATH = dir;
  process.env.EXOMIND_NOTES_ROOT = dir;
  const log = join(dir, "calls");
  const fixture = (indexExit: number) =>
    writeFileSync(
      join(dir, "exom"),
      `#!/bin/sh\necho "$*" >> '${log}'\n[ "$1" = index ] && { echo broken >&2; exit ${indexExit}; }\necho CAPTURE_OK\n`,
      { mode: 0o755 },
    );
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  registerExoMind({
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
    on: () => {},
  } as any);
  const index = `index --notes-root ${dir} --out-root ${join(dir, ".neural")}`;

  fixture(0);
  const ok = await tools.get("exom_capture").execute("id", { input: "one" });
  assert.equal(ok.content[0].text, "CAPTURE_OK");
  await commands.get("remember").handler("two", {});
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    `capture --input one --notes-root ${dir}`,
    index,
    `capture --input two --notes-root ${dir}`,
    index,
  ]);

  fixture(3);
  const partial = await tools.get("exom_capture").execute("id", { input: "three" });
  assert.equal(partial.details.ok, true);
  assert.match(partial.content[0].text, /^CAPTURE_OK\nThe note is saved, but the index update failed.*broken$/);
});

test("exomind: registers tools and commands with Pi ExtensionAPI", () => {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const events = new Map<string, any>();

  const fakePi: any = {
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (name: string, def: any) => commands.set(name, def),
    on: (name: string, handler: any) => events.set(name, handler),
  };

  registerExoMind(fakePi);

  assert.ok(tools.has("exom_recall"));
  assert.ok(tools.has("exom_capture"));
  assert.ok(commands.has("remember"));
  assert.ok(commands.has("recall"));
  assert.ok(events.has("session_start"));
  assert.ok(events.has("before_agent_start"));
});
