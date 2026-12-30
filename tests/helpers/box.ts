import assert from "node:assert/strict";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

export const colorTheme = {
  fg: (color: string, text: string) => `\x1b[3${color.length % 8}m${text}\x1b[39m`,
  bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
  strikethrough: (text: string) => `\x1b[9m${text}\x1b[29m`,
} as any;

export const strip = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line));

/** Dialogs that stay narrow on wide terminals pass the width they stop growing at. */
export function assertBoxFits(render: (width: number) => readonly string[], maxWidth = 200): void {
  for (let available = 1; available <= 200; available++) {
    const width = Math.min(available, maxWidth);
    const lines = render(available);
    for (const [index, line] of lines.entries()) {
      assert.ok(!line.includes("\n"));
      assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
      if (width < 5) continue;
      assert.equal(visibleWidth(line), width, `width ${width}: box edges line up`);
      const edge = index === 0 ? /^╭─.*╮$/ : index === lines.length - 1 ? /^╰─.*╯$/ : /^(│.*│|├─.*┤)$/;
      assert.match(stripTerminalSequences(line), edge);
    }
  }
}
