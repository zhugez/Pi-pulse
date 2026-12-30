import assert from "node:assert/strict";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

export const colorTheme = {
  fg: (color: string, text: string) => `\x1b[3${color.length % 8}m${text}\x1b[39m`,
  bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
  strikethrough: (text: string) => `\x1b[9m${text}\x1b[29m`,
} as any;

export const strip = (lines: readonly string[]): string[] => lines.map((line) => stripTerminalSequences(line));

export function assertBoxFits(render: (width: number) => string[]): void {
  for (let width = 1; width <= 200; width++) {
    const lines = render(width);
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
