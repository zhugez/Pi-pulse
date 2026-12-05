import { randomBytes } from "node:crypto";
import { runtimeFile } from "../runtime-dir.js";

/**
 * Per-process socket path: a unix socket inside the private runtime directory,
 * or a named pipe on Windows. The Windows name gets random bytes because a
 * pipe cannot live in a directory we control the mode of — a pid-derived name
 * would be trivially guessable by any local process.
 */
export function defaultSocketPath(): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\pi-claude-handoff-${process.pid}-${randomBytes(12).toString("hex")}`;
  }
  return runtimeFile("handoff.sock");
}
