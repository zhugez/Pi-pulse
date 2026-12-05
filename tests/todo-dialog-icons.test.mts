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
