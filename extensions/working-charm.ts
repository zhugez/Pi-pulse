import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { charmSpinnerFrames } from "./shared/ui/index.ts";

/** Replace the default streaming spinner with Pi Pulse's breathing-bloom charm. */
export default function registerWorkingCharm(pi: ExtensionAPI): void {
  const apply = (ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWorkingIndicator({ frames: charmSpinnerFrames(ctx.ui.theme), intervalMs: 140 });
  };
  pi.on("session_start", (_event, ctx) => apply(ctx));
  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.mode === "tui") ctx.ui.setWorkingIndicator();
  });
}
