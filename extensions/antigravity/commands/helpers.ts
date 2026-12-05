import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { rememberAccount } from "../auth/accounts.js";
import { loginAntigravity } from "../auth/oauth.js";
import { runWithDiagnostics } from "../diagnostics/diagnostics.js";
import { PROVIDER_ID } from "../models/models.js";
import { fetchAccountUsage, resolveApiKeyFromContext } from "../usage/usage.js";

import { emitCommandOutput } from "../../shared/command-output.ts";
export { emitCommandOutput };

export async function loginAndRemember(
  callbacks: Parameters<typeof loginAntigravity>[0],
): ReturnType<typeof loginAntigravity> {
  const credentials = await loginAntigravity(callbacks);
  rememberAccount(credentials);
  return credentials;
}

export async function withUsage(
  ctx: ExtensionCommandContext,
  fn: (usage: Awaited<ReturnType<typeof fetchAccountUsage>>) => string,
): Promise<void> {
  try {
    const apiKey = await resolveApiKeyFromContext(ctx);
    if (!apiKey) {
      emitCommandOutput(
        ctx,
        `No Antigravity credentials. Run /login ${PROVIDER_ID} first.`,
        "warning",
      );
      return;
    }
    if (ctx.hasUI) ctx.ui.notify("Fetching Antigravity usage…", "info");
    const usage = await runWithDiagnostics(() => fetchAccountUsage(apiKey));
    emitCommandOutput(ctx, fn(usage));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    emitCommandOutput(ctx, `Antigravity usage failed: ${msg}`, "warning");
  }
}
