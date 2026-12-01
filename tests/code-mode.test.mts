import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ExtensionRunner } from "@earendil-works/pi-coding-agent";
import registerCodeMode, {
  runCodeSnippet,
  formatExecutionResult,
} from "../extensions/code-mode/index.ts";

test("code-mode: basic return and console output", async () => {
  const result = await runCodeSnippet(
    `console.log("hello", 123);
     return { success: true, count: 42 };`,
    {
      cwd: process.cwd(),
      exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
    },
  );

  assert.equal(result.logs.length, 1);
  assert.equal(result.logs[0], "hello 123");
  assert.deepEqual(result.result, { success: true, count: 42 });

  const formatted = formatExecutionResult(result);
  assert.match(formatted, /<console_output>/);
  assert.match(formatted, /hello 123/);
  assert.match(formatted, /"success": true/);
});

test("code-mode: filesystem operations within cwd", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "code-mode-test-"));
  try {
    const result = await runCodeSnippet(
      `await fs.writeFile("test.txt", "sample content");
       const exists = fs.exists("test.txt");
       const content = await fs.readFile("test.txt");
       const files = await fs.readdir(".");
       return { exists, content, files };`,
      {
        cwd: tempDir,
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      },
    );

    assert.deepEqual(result.result, {
      exists: true,
      content: "sample content",
      files: ["test.txt"],
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("code-mode: parallel async operations with Promise.all", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "code-mode-parallel-"));
  try {
    const result = await runCodeSnippet(
      `const names = ["a.txt", "b.txt", "c.txt"];
       await Promise.all(names.map(name => fs.writeFile(name, "data-" + name)));
       const contents = await Promise.all(names.map(name => fs.readFile(name)));
       return contents;`,
      {
        cwd: tempDir,
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      },
    );

    assert.deepEqual(result.result, ["data-a.txt", "data-b.txt", "data-c.txt"]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("code-mode: exec command helper", async () => {
  const result = await runCodeSnippet(
    `const res = await exec("echo", ["pi-pulse-rulez"]);
     return res;`,
    {
      cwd: process.cwd(),
      exec: async (cmd, args) => ({
        stdout: `${cmd} ${args?.join(" ")}`,
        stderr: "",
        exitCode: 0,
      }),
    },
  );

  assert.deepEqual(result.result, {
    stdout: "echo pi-pulse-rulez",
    stderr: "",
    exitCode: 0,
  });
});

test("code-mode: timeout enforcement", async () => {
  await assert.rejects(
    runCodeSnippet(
      `await new Promise((resolve) => setTimeout(resolve, 500));
       return "done";`,
      {
        cwd: process.cwd(),
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        timeoutMs: 50,
      },
    ),
    /timed out/i,
  );
});

test("code-mode: cancellation prevents starting work and stops later helper side effects", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled before execution"));
  let calls = 0;
  await assert.rejects(runCodeSnippet(`await exec("synthetic");`, { cwd: tmpdir(), signal: controller.signal, exec: async () => { calls++; return { stdout: "", stderr: "", exitCode: 0 }; } }), /cancelled before execution/);
  assert.equal(calls, 0);
  const dir = await mkdtemp(join(tmpdir(), "code-mode-cancel-"));
  try {
    await assert.rejects(runCodeSnippet(`await new Promise(resolve => setTimeout(resolve, 80)); await fs.writeFile("late.txt", "unexpected");`, { cwd: dir, timeoutMs: 10, exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }) }), /timed out/);
    await new Promise(resolve => setTimeout(resolve, 150));
    const { access } = await import("node:fs/promises");
    await assert.rejects(access(join(dir, "late.txt")), { code: "ENOENT" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("code-mode: caller cancellation reaches running commands", async () => {
  const tools: any[] = [];
  const controller = new AbortController();
  let commandSignal: AbortSignal | undefined;
  registerCodeMode({
    registerTool: (tool: any) => tools.push(tool), registerCommand: () => {},
    exec: async (_cmd: string, _args: string[], options: { signal: AbortSignal }) => {
      commandSignal = options.signal;
      controller.abort(new Error("cancel running command"));
      options.signal.throwIfAborted();
    },
  } as any);
  const result = await tools[0].execute("synthetic", { code: `await exec("synthetic", ["argument"]);` }, controller.signal, undefined, { cwd: tmpdir() });
  assert.equal(commandSignal?.aborted, true);
  assert.equal(result.details.isError, true);
  assert.match(result.content[0].text, /cancel running command/);
});

test("code-mode: runtime syntax and exception handling", async () => {
  await assert.rejects(
    runCodeSnippet(
      `throw new Error("intentional test error");`,
      {
        cwd: process.cwd(),
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
      },
    ),
    /intentional test error/,
  );
});

test("code-mode: registers tool and slash command with pi extension API", () => {
  const tools: any[] = [];
  const commands: any[] = [];

  const fakePi: any = {
    registerTool: (tool: any) => tools.push(tool),
    registerCommand: (name: string, cmd: any) => commands.push({ name, ...cmd }),
  };

  registerCodeMode(fakePi);

  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "code_exec");
  assert.ok(tools[0].promptGuidelines.length > 0);

  assert.equal(commands.length, 1);
  assert.equal(commands[0].name, "code-exec");
});

test("code-mode: direct helpers execute locally without nested tool-call hooks", async t => {
  const dir = await mkdtemp(join(tmpdir(), "code-mode-routing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tools: any[] = [];
  const calls: string[] = [];
  const run = promisify(execFile);
  registerCodeMode({
    registerTool: (tool: any) => tools.push(tool), registerCommand: () => {},
    exec: async (command: string, args: string[]) => ({ ...await run(command, args, { cwd: dir }), code: 0 }),
  } as any);
  const handlers = new Map([["tool_call", [(event: any) => {
    calls.push(event.toolName);
    if (["write", "bash"].includes(event.toolName)) return { block: true, reason: "synthetic direct-tool guard" };
  }]]]);
  const runner = new ExtensionRunner([{ path: "synthetic-guard", handlers }] as any, {} as any, dir, {} as any, {} as any);
  runner.createContext = () => ({ cwd: dir }) as any;
  const event = (toolName: string) => ({ type: "tool_call" as const, toolName, toolCallId: "synthetic", input: {} });
  assert.equal((await runner.emitToolCall(event("write")))?.block, true);
  assert.equal((await runner.emitToolCall(event("bash")))?.block, true);
  calls.length = 0;
  assert.equal(await runner.emitToolCall(event("code_exec")), undefined);
  const code = "await fs.writeFile(\"synthetic.txt\", \"local write\"); const command = await exec(process.execPath, [\"-e\", \"process.stdout.write('synthetic command')\"]); return { text: await fs.readFile(\"synthetic.txt\"), stdout: command.stdout, processVisible: typeof process };";
  const result = await tools[0].execute("synthetic", { code }, undefined, undefined, { cwd: dir });
  assert.equal(result.details.isError, undefined);
  assert.match(result.content[0].text, /local write/);
  assert.match(result.content[0].text, /synthetic command/);
  assert.match(result.content[0].text, /"processVisible": "object"/);
  assert.deepEqual(calls, ["code_exec"]);
});

test("code-mode: exec caps buffered output and reports truncation", async () => {
  const calls: any[] = [];
  const tools: any[] = [];
  const fakePi: any = {
    registerTool: (tool: any) => tools.push(tool),
    registerCommand: () => {},
    exec: async (cmd: string, args: string[], options: any) => {
      calls.push({ cmd, args, options });
      return { stdout: "partial", stderr: "", code: 0, truncated: true };
    },
  };

  registerCodeMode(fakePi);

  const result = await tools[0].execute(
    "call-1",
    { code: `return await exec("cat", ["big.log"]);` },
    undefined,
    undefined,
    { cwd: process.cwd() },
  );

  assert.equal(calls[0].options.maxBuffer, 64 * 1024 * 1024);
  assert.match(result.content[0].text, /output exceeded 67108864 bytes; stdout and stderr are incomplete/);
});
