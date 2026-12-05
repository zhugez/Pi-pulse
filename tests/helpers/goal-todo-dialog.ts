import assert from 'node:assert/strict';
import type { Theme } from '@earendil-works/pi-coding-agent';
import { visibleWidth, type Component } from '@earendil-works/pi-tui';
import type { Task } from '../../extensions/todo/tool/types.ts';

export const theme = {
  fg: (_color: string, value: string) => value,
  bg: (_color: string, value: string) => value,
  bold: (value: string) => value,
  strikethrough: (value: string) => value,
} as Theme;

export const WIDTHS = Array.from({ length: 83 }, (_, i) => i + 38);

export const OLD = /[✓✔✗✘▸▹◌●○◐◑■□★☆☑⛽⟡⏸▴▾⊙✎▰▱⊘⛓☰∅›▓▒]|\[[ x~]\]/;

export const tasks: Task[] = [
  { id: 1, subject: 'Finished', status: 'completed' },
  { id: 2, subject: 'Current', status: 'in_progress', blockedBy: [1], activeForm: 'rendering' },
  { id: 3, subject: 'Tiếp theo 中文 e\u0301 '.repeat(5), status: 'pending' },
];

export function checkLines(name: string, lines: readonly string[], width: number): void {
  assert.ok(lines.length, `${name}: component must render`);
  for (const line of lines) {
    assert.doesNotMatch(line, OLD, `${name}: retired marker in ${JSON.stringify(line)}`);
    assert.ok(visibleWidth(line) <= width, `${name}@${width}: ${visibleWidth(line)} cells: ${JSON.stringify(line)}`);
  }
}

export function checkWidths(name: string, component: Component): void {
  for (const width of WIDTHS) {
    component.invalidate();
    checkLines(name, component.render(width), width);
  }
}
