import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Text, type Component } from '@earendil-works/pi-tui';
import {
  formatCommandTaskLine,
  formatOverlayTaskLine,
  renderTodoCall,
  renderTodoResult,
} from '../extensions/todo/view/format.ts';
import { assertBoxFits, colorTheme, strip } from './helpers/box.ts';
import { theme, tasks, checkWidths } from './helpers/goal-todo-dialog.ts';

// Todo's config dependency ships TypeScript; use Pi's own loader for this branch.
const { createJiti } = createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'))('jiti');

const loadTodo = createJiti(import.meta.url);

const { TodoOverlay } = (await loadTodo.import(
  new URL('../extensions/todo/todo-overlay.js', import.meta.url).href,
)) as typeof import('../extensions/todo/todo-overlay.ts');

const { __resetState, replaceState, setActiveRenderSession } = (await loadTodo.import(
  new URL('../extensions/todo/state/store.js', import.meta.url).href,
)) as typeof import('../extensions/todo/state/store.ts');

test('todo overlay, tool cards, dependency markers and command rows stay consistent', () => {
  __resetState();
  const overlay = new TodoOverlay();
  let component: Component | undefined;
  replaceState('icons', { tasks, nextId: 4 });
  setActiveRenderSession('icons');
  overlay.setUICtx({
    theme,
    setWidget: (_key: string, factory: unknown) => {
      if (typeof factory === 'function') component = factory({ requestRender() {} }, theme);
    },
  } as unknown as ExtensionContext['ui']);
  try {
    overlay.update();
    assert.ok(component);
    assert.match(component.render(80).join('\n'), /.*Todos/);
    checkWidths('todo-overlay', component);
    overlay.toggleCollapse();
    checkWidths('todo-collapsed', component);
    for (const task of tasks) {
      const status = task.status === 'completed' ? '' : task.status === 'in_progress' ? '' : '';
      assert.ok(formatOverlayTaskLine(task, theme, true).startsWith(status));
      checkWidths('todo-row', new Text(formatOverlayTaskLine(task, theme, true), 0, 0));
      checkWidths('todos-command-row', new Text(formatCommandTaskLine(task, status), 0, 0));
    }
    for (const action of ['create', 'update', 'get', 'list', 'delete', 'clear'] as const) {
      checkWidths(
        `todo-call-${action}`,
        renderTodoCall({ action, id: 2, subject: 'Current' }, theme, { tasks, nextId: 4 }),
      );
      checkWidths(
        `todo-result-${action}`,
        renderTodoResult({ details: { action, params: { id: 2 }, tasks, nextId: 4 } }, theme),
      );
    }
    const failure = renderTodoResult({ content: [{ type: 'text', text: 'Failed' }] }, theme, true);
    assert.match(failure.render(80).join('\n'), / Failed/);
    checkWidths('todo-error', failure);
  } finally {
    overlay.dispose();
    __resetState();
  }
});

test('todo overlay is a box that keeps its line budget, overflow summary and collapsed hint', () => {
  __resetState();
  const overlay = new TodoOverlay();
  let component: Component | undefined;
  let expanded = false;
  const show = (count: number, status: 'pending' | 'completed' = 'pending') => {
    const many = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      subject: `Task ${i + 1} ${'計画 '.repeat(20)}`,
      status: i < 2 ? ('completed' as const) : status,
    }));
    replaceState('box', { tasks: many, nextId: count + 1 });
    overlay.update();
  };
  const render = (width: number) => {
    const lines = component!.render(width);
    assert.equal(lines.at(-1), '', 'a spacer separates the box from the editor');
    return lines.slice(0, -1);
  };
  setActiveRenderSession('box');
  overlay.setUICtx({
    theme: colorTheme,
    getToolsExpanded: () => expanded,
    setWidget: (_key: string, factory: unknown) => {
      component = typeof factory === 'function' ? factory({ requestRender() {} }, colorTheme) : undefined;
    },
  } as unknown as ExtensionContext['ui']);
  try {
    show(10);
    assertBoxFits(render);
    assert.equal(render(72).length, 12, 'ten tasks fill the default twelve rows');
    assert.match(strip(render(72))[0]!, /^╭─ ✿ . Todos \(2\/10\) ─+╮$/u);
    assert.match(strip(render(72)).at(-1)!, /^╰─ ✿ ─+╯$/);

    for (const [count, summary] of [
      [11, '+1 more (1 completed)'],
      [15, '+5 more (2 completed, 3 pending)'],
    ] as const) {
      show(count);
      assertBoxFits(render);
      assert.equal(render(72).length, 12);
      assert.ok(strip(render(72)).at(-1)!.startsWith(`╰─ ${summary} ─`));
    }
    expanded = true;
    assert.equal(render(72).length, 17, 'expanded tool output shows every task');
    expanded = false;

    overlay.toggleCollapse();
    assertBoxFits(render);
    assert.equal(render(72).length, 2);
    assert.match(strip(render(72))[1]!, /^╰─ \S+ to expand ─+╯$/);
    overlay.toggleCollapse();

    show(3, 'completed');
    assert.match(strip(render(72))[0]!, /^╭─ ♡ . Todos \(3\/3\) ─+╮$/u);
    overlay.hideCompletedTasksFromPreviousTurn();
    overlay.update();
    assert.equal(component, undefined, 'the widget goes away once completed tasks are hidden');
  } finally {
    overlay.dispose();
    __resetState();
  }
});
