import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';

export function emitCommandOutput(
  ctx: ExtensionCommandContext,
  text: string,
  type: 'info' | 'warning' | 'error' = 'info',
): void {
  if (ctx.hasUI) {
    ctx.ui.notify(text, type);
    return;
  }
  if (type === 'warning' || type === 'error') {
    console.error(text);
  } else {
    console.log(text);
  }
}
