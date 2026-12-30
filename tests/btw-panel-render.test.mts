import assert from 'node:assert/strict';
import test from 'node:test';
import { initTheme } from '@earendil-works/pi-coding-agent';
import { SideChat } from '../extensions/btw/side-chat.ts';
import { assertBoxFits, colorTheme as theme, strip } from './helpers/box.ts';
import { assistant } from './helpers/btw.ts';

initTheme('dark');

const question = (text: string): any => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 });

test('btw: the panel names its state and model and follows the end of the thread', () => {
  const side = new SideChat({} as any);
  side.modelId = 'claude-完了-model';
  side.status = 'error: request\nfailed';
  side.thread = [question('why?'), assistant([{ type: 'text', text: 'Because 完了 **pastel** wins.' }])];
  const panel = side.panel(theme);

  let lines = strip(panel.render(72));
  assert.match(lines[0]!, /^╭─ ♡ btw · error: request failed ─+ claude-完了-model ─╮$/);
  assert.match(lines.join('\n'), /│ › why\?[\s\S]*│ Because 完了 pastel wins\. +│/);
  assert.match(lines.at(-1)!, /^╰─ \/btw:stop · \/btw:clear · \/btw:inject · \/btw hides ─+╯$/);
  assert.match(strip(panel.render(30)).at(-1)!, /\/btw hides/);
  assertBoxFits((width) => panel.render(width));

  side.run = { controller: new AbortController(), readonly: true, messages: [], tool: 'read' };
  side.run.partial = assistant([{ type: 'text', text: Array.from({ length: 90 }, (_, i) => `- item ${i}`).join('\n') }]);
  // accent.length 6 % 8 → \x1b[36m in the test theme: an active run's state is accent, not dim.
  assert.ok(panel.render(90)[0]!.includes('\x1b[36mrunning read'), 'active run state wears the accent color');
  lines = strip(panel.render(90));
  assert.match(lines[0]!, /^╭─ ✿ btw · read-only · running read ─/);
  assert.match(lines[1]!, /^│ ↑ \d+ earlier lines/);
  assert.match(lines.at(-2)!, /item 89/);
  assert.ok(lines.length <= Math.max(6, Math.floor((process.stdout.rows || 30) * 0.4)) + 2);
  assertBoxFits((width) => panel.render(width));
});

test('btw: an empty panel still fits every width', () => {
  assertBoxFits((width) => new SideChat({} as any).panel(theme).render(width));
});
