import { unlinkSync } from "node:fs";
import { runtimeFile } from "../runtime-dir.js";

/**
 * Where a spawn's system prompt is staged. Scoped to the CLI session so
 * concurrent turns in one pi process cannot clobber each other.
 */
export function systemPromptFilePath(sessionKey?: string): string {
  // In the private 0700 runtime directory, written 0600: the prompt carries
  // pi's instructions and the host's project context, which used to sit in a
  // world-readable /tmp file under a pid-derived name.
  const suffix = sessionKey
    ? `-${sessionKey.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128)}`
    : "";
  return runtimeFile(`claude-cli-sysprompt${suffix}.txt`);
}

/**
 * Clean up the temp system prompt file created by spawnClaude.
 * Safe to call multiple times or when no file exists.
 *
 * Pass the same CLI session key the spawn used; omitting it cleans the
 * unscoped path, which is all a spawn without a session id creates.
 */
export function cleanupSystemPromptFile(sessionKey?: string): void {
  try {
    unlinkSync(systemPromptFilePath(sessionKey));
  } catch {
    // File doesn't exist or already deleted — ignore
  }
}
