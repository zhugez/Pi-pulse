import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import * as fsPromises from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";

export interface CodeSnippetHelpers {
  cwd: string;
  exec: (command: string, args?: string[], signal?: AbortSignal) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CodeSnippetExecution {
  result: unknown;
  logs: string[];
  durationMs: number;
}

const MAX_OUTPUT_CHARS = 64_000;

function truncateOutput(text: string, maxLen = MAX_OUTPUT_CHARS): string {
  if (text.length <= maxLen) return text;
  const half = Math.floor(maxLen / 2);
  const omitted = text.length - maxLen;
  return `${text.slice(0, half)}\n... [${omitted} characters omitted] ...\n${text.slice(-half)}`;
}

// ponytail: fixed 64 MiB stdout/stderr ceiling per command. Raise it or stream to a file if a
// snippet legitimately needs more; 256 MiB (pi's default) risks a multi-hundred-MB JS heap.
const MAX_EXEC_BUFFER_BYTES = 64 * 1024 * 1024;

function makeExecHelper(pi: ExtensionAPI) {
  return async (cmd: string, args: string[] = [], signal?: AbortSignal) => {
    const options = { maxBuffer: MAX_EXEC_BUFFER_BYTES, signal };
    const res = args.length > 0
      ? await pi.exec(cmd, args, options)
      : await pi.exec("bash", ["-c", cmd], options);
    return {
      stdout: res.stdout,
      stderr: res.truncated
        ? `${res.stderr}\n[pi] command output exceeded ${MAX_EXEC_BUFFER_BYTES} bytes; stdout and stderr are incomplete.`
        : res.stderr,
      exitCode: res.code,
    };
  };
}

export async function runCodeSnippet(
  code: string,
  helpers: CodeSnippetHelpers,
): Promise<CodeSnippetExecution> {
  helpers.signal?.throwIfAborted();
  const abortController = new AbortController();
  const timeoutMs = helpers.timeoutMs ?? 30_000;
  const logs: string[] = [];
  const startTime = Date.now();

  const customConsole = {
    log: (...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
    },
    error: (...args: unknown[]) => {
      logs.push("[ERROR] " + args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
    },
    warn: (...args: unknown[]) => {
      logs.push("[WARN] " + args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
    },
    info: (...args: unknown[]) => {
      logs.push(args.map((a) => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
    },
  };

  const safeFs = {
    readFile: (filePath: string, encoding: BufferEncoding = "utf8") => {
      abortController.signal.throwIfAborted();
      const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(helpers.cwd, filePath);
      return fsPromises.readFile(resolved, { encoding });
    },
    writeFile: (filePath: string, data: string | Uint8Array, encoding: BufferEncoding = "utf8") => {
      abortController.signal.throwIfAborted();
      const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(helpers.cwd, filePath);
      return fsPromises.writeFile(resolved, data, { encoding });
    },
    readdir: (dirPath = ".") => {
      abortController.signal.throwIfAborted();
      const resolved = path.isAbsolute(dirPath) ? dirPath : path.resolve(helpers.cwd, dirPath);
      return fsPromises.readdir(resolved);
    },
    stat: (targetPath: string) => {
      abortController.signal.throwIfAborted();
      const resolved = path.isAbsolute(targetPath) ? targetPath : path.resolve(helpers.cwd, targetPath);
      return fsPromises.stat(resolved);
    },
    exists: (targetPath: string) => {
      abortController.signal.throwIfAborted();
      const resolved = path.isAbsolute(targetPath) ? targetPath : path.resolve(helpers.cwd, targetPath);
      return existsSync(resolved);
    },
  };

  // Compile async function
  // We wrap the code inside an async IIFE or function body with top-level return support
  const asyncFunctionConstructor = Object.getPrototypeOf(async () => {}).constructor;
  const runner = new asyncFunctionConstructor(
    "fs",
    "exec",
    "console",
    "cwd",
    "path",
    `"use strict";
${code}`,
  );

  const timeoutTimer = setTimeout(() => {
    abortController.abort(new Error(`Code execution timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onAbort = () => abortController.abort(helpers.signal?.reason ?? new Error("Code execution cancelled"));
  helpers.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const raceAbort = new Promise<never>((_, reject) => {
      abortController.signal.addEventListener("abort", () => {
        reject(abortController.signal.reason);
      }, { once: true });
    });

    const execPromise = runner(
      safeFs,
      (command: string, args?: string[]) => {
        abortController.signal.throwIfAborted();
        return helpers.exec(command, args, abortController.signal);
      },
      customConsole,
      helpers.cwd,
      path,
    );

    const result = await Promise.race([execPromise, raceAbort]);
    return {
      result,
      logs,
      durationMs: Date.now() - startTime,
    };
  } finally {
    clearTimeout(timeoutTimer);
    helpers.signal?.removeEventListener("abort", onAbort);
  }
}

export function formatExecutionResult(exec: CodeSnippetExecution): string {
  const parts: string[] = [];

  if (exec.logs.length > 0) {
    parts.push("<console_output>\n" + exec.logs.join("\n") + "\n</console_output>");
  }

  if (exec.result !== undefined) {
    const formattedResult =
      typeof exec.result === "string"
        ? exec.result
        : JSON.stringify(exec.result, null, 2);
    parts.push("Result:\n" + truncateOutput(formattedResult));
  } else if (exec.logs.length === 0) {
    parts.push("Script completed successfully with no output.");
  }

  return parts.join("\n\n");
}

export default function registerCodeMode(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "code_exec",
    label: "Code Execution (Code Mode)",
    description:
      "Run async JavaScript in the Pi process to orchestrate file operations, commands, and data processing. Code uses host process permissions. Direct fs/exec helpers do not emit nested tool calls.",
    promptSnippet: "Execute programmatic async JavaScript to orchestrate operations without context bloat",
    promptGuidelines: [
      "Use code_exec when you need to perform multiple reads, checks, searches, or commands in parallel or sequentially and only need the final filtered summary.",
      "The code runs as an async function body. Top-level 'await' and 'return' are supported.",
      "Available globals: 'fs' (readFile, writeFile, readdir, stat, exists), 'exec(cmd, args)', 'console.log(...)', 'cwd', 'path', 'Promise', 'JSON'.",
      "Code runs in the Pi process with its permissions. Direct fs/exec helpers bypass per-tool read/write/bash hooks.",
      "Always return the final filtered data or summary instead of dumping raw file trees or full bodies.",
    ],
    parameters: Type.Object({
      code: Type.String({
        description: "The JavaScript async function body to execute. Support await and return.",
      }),
      timeoutMs: Type.Optional(
        Type.Number({
          description: "Optional execution timeout in milliseconds (default: 30000).",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      onUpdate?.({
        content: [{ type: "text", text: "Running code snippet…" }],
        details: {},
      });

      const execHelper = makeExecHelper(pi);

      try {
        const execution = await runCodeSnippet(params.code, {
          cwd: ctx.cwd,
          exec: execHelper,
          timeoutMs: params.timeoutMs,
          signal,
        });

        const outputText = formatExecutionResult(execution);
        return {
          content: [{ type: "text", text: outputText }],
          details: { durationMs: execution.durationMs, logsCount: execution.logs.length },
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: "text", text: `Execution error: ${msg}` }],
          details: { isError: true },
        };
      }
    },
  });

  pi.registerCommand("code-exec", {
    description: "Run a quick JavaScript snippet in code mode (/code-exec <code...>)",
    handler: async (args, ctx) => {
      const code = args.trim();
      if (!code) {
        if (ctx.hasUI) ctx.ui.notify("Usage: /code-exec <code...>", "warning");
        else console.log("Usage: /code-exec <code...>");
        return;
      }

      try {
        const execHelper = makeExecHelper(pi);

        const execution = await runCodeSnippet(code, {
          cwd: ctx.cwd,
          exec: execHelper,
          timeoutMs: 30_000,
        });

        const outputText = formatExecutionResult(execution);
        if (ctx.hasUI) ctx.ui.notify(outputText, "info");
        else console.log(outputText);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (ctx.hasUI) ctx.ui.notify(`Execution error: ${msg}`, "error");
        else console.error(`Execution error: ${msg}`);
      }
    },
  });
}
