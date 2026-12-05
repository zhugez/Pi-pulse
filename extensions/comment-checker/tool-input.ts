import { isRecord } from '../shared/guards.ts';

import type { CheckerEdit } from './core.ts';

export function getString(input: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export function getEdits(value: unknown): CheckerEdit[] {
  if (!Array.isArray(value)) return [];
  const edits: CheckerEdit[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const oldString = getString(item, ['oldString', 'old_string']);
    const newString = getString(item, ['newString', 'new_string']);
    if (oldString === undefined || newString === undefined) continue;
    edits.push({ old_string: oldString, new_string: newString });
  }
  return edits;
}
