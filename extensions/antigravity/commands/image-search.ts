import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { generateAntigravityImage, parseImageCommandArgs } from "../image/image.js";
import { PROVIDER_ID } from "../models/models.js";
import { executeAntigravitySearch, parseSearchCommandArgs } from "../search/search.js";
import { resolveApiKeyFromContext } from "../usage/usage.js";
import { redactSecrets } from "../utils/security.js";
import { emitCommandOutput } from "./helpers.js";

export function registerImageAndSearchCommands(pi: ExtensionAPI): void {
  pi.registerCommand("antigravity.image", {
    description:
      "Generate an image via Antigravity (usage: /antigravity.image [--ratio 16:9] <prompt>)",
    handler: async (args, ctx) => {
      const parsed = parseImageCommandArgs(args || "");
      if (!parsed.prompt) {
        emitCommandOutput(
          ctx,
          "Usage: /antigravity.image [--ratio 16:9] [--model gemini-nano-banana-3] [--path file.png] <prompt>",
          "warning",
        );
        return;
      }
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
        if (ctx.hasUI) ctx.ui.notify("Generating Antigravity image…", "info");
        const result = await generateAntigravityImage({
          apiKey,
          cwd: ctx.cwd,
          prompt: parsed.prompt,
          aspectRatio: parsed.aspectRatio,
          model: parsed.model,
          path: parsed.path,
        });
        emitCommandOutput(ctx, `Saved image to ${result.savedPaths.join(", ")}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        emitCommandOutput(ctx, `Antigravity image failed: ${redactSecrets(msg)}`, "warning");
      }
    },
  });

  pi.registerCommand("antigravity.search", {
    description:
      "Search the web via Antigravity Grounding (usage: /antigravity.search [--thinking] [--url <url>] <query>)",
    handler: async (args, ctx) => {
      const parsed = parseSearchCommandArgs(args || "");
      if (!parsed.query) {
        emitCommandOutput(
          ctx,
          "Usage: /antigravity.search [--thinking] [--url <url>] <query>",
          "warning",
        );
        return;
      }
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
        if (ctx.hasUI) ctx.ui.notify("Searching Google via Antigravity Grounding…", "info");
        const result = await executeAntigravitySearch({
          apiKey,
          query: parsed.query,
          urls: parsed.urls,
          thinking: parsed.thinking,
        });
        emitCommandOutput(ctx, result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        emitCommandOutput(ctx, `Antigravity search failed: ${redactSecrets(msg)}`, "warning");
      }
    },
  });
}
