import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ExtensionContext, KeybindingsManager, Theme } from '@earendil-works/pi-coding-agent';
import { Text, visibleWidth, type Component, type TUI } from '@earendil-works/pi-tui';
import { buildDraftConfirmationText, buildTweakConfirmationText } from '../extensions/goal/goal-draft.ts';
import { buildGoalTaskDetailBlock } from '../extensions/goal/goal-format.ts';
import { buildGoalCreatedReport } from '../extensions/goal/goal-policy.ts';
import { runGoalQuestionnaire } from '../extensions/goal/goal-questionnaire.ts';
import type { GoalRecord } from '../extensions/goal/goal-record.ts';
import type { GoalCore } from '../extensions/goal/goal-state.ts';
import { renderConfirmationTasks, showTaskConfirmation } from '../extensions/goal/goal-task-confirmation.ts';
import { GoalControlsDialog } from '../extensions/goal/widgets/goal-controls-dialog.ts';
import { showEscapeDialog } from '../extensions/goal/widgets/goal-escape-dialog.ts';
import { buildGoalRunningNotification } from '../extensions/goal/widgets/goal-notifications.ts';
import { showTaskListOverlay } from '../extensions/goal/widgets/task-list-overlay.ts';
import { theme, WIDTHS, checkLines, checkWidths } from './helpers/goal-todo-dialog.ts';

const goal: GoalRecord = {
  id: 'icon-goal',
  objective: 'Kiểm tra icon 中文 e\u0301',
  status: 'active',
  autoContinue: true,
  sisyphus: false,
  usage: { activeSeconds: 1, tokensUsed: 2 },
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  taskList: {
    blockCompletion: true,
    proposedAt: new Date(0).toISOString(),
    tasks: [
      { id: 'done', title: 'Finished', status: 'complete', evidence: 'verified' },
      { id: 'skip', title: 'Skipped', status: 'skipped' },
      { id: 'next', title: 'Tiếp theo 中文 e\u0301 '.repeat(4), status: 'pending', verificationContract: 'run tests' },
    ],
  },
};

type DisposableComponent = Component & { dispose?(): void };

/** Exercise the real component factories without mutating a live Pi session. */
async function capture(
  open: (ctx: ExtensionContext) => Promise<unknown>,
  inspect: (component: DisposableComponent) => void,
): Promise<void> {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'pi-icon-dialog-'));
  let called = false;
  const tui = {
    terminal: { rows: 160, columns: 120 },
    previousLines: [],
    getShowHardwareCursor: () => false,
    setShowHardwareCursor: () => {},
    requestRender: () => {},
  } as unknown as TUI;
  const keymap = { matches: () => false } as unknown as KeybindingsManager;
  const ctx = {
    cwd,
    hasUI: true,
    mode: 'tui',
    ui: {
      theme,
      setWorkingVisible: () => {},
      custom: async (
        factory: (
          t: TUI,
          th: Theme,
          kb: KeybindingsManager,
          done: () => void,
        ) => DisposableComponent | Promise<DisposableComponent>,
      ) => {
        called = true;
        const component = await factory(tui, theme, keymap, () => {});
        try {
          inspect(component);
        } finally {
          component.dispose?.();
        }
        return { decision: 'cancel', cancelled: true, questions: [], answers: [] };
      },
    },
  } as unknown as ExtensionContext;
  try {
    await open(ctx);
    assert.ok(called, 'must exercise ctx.ui.custom, not the headless fallback');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('questionnaire converts legacy checkbox markers and survives terminal resize', async () => {
  await capture(
    (ctx) =>
      runGoalQuestionnaire(
        ctx,
        [
          {
            id: 'confirm',
            question: 'Confirm icons',
            context: '│   [x] done: Finished\n│   [~] skip: Skipped\n[ ] next: Pending',
            options: ['Confirm', 'Continue chatting'],
            recommended: 0,
            allowCustom: false,
          },
          { id: 'second', question: 'Second tab', options: ['OK'], allowCustom: false },
        ],
        { defaultEnabled: true },
      ),
    (component) => {
      const wide = component.render(120).join('\n');
      assert.match(wide, /.*done/);
      assert.match(wide, /.*skip/);
      assert.match(wide, /.*next/);
      // Deliberately resize without invalidate: the host can supply a new width directly.
      checkLines('questionnaire-resize', component.render(38), 38);
      checkWidths('questionnaire', component);
      component.handleInput?.('a');
      assert.match(component.render(80).join('\n'), /.*Auditor disabled/);
      component.handleInput?.('\r');
      assert.match(component.render(80).join('\n'), / confirm/);
      checkWidths('questionnaire-second-tab', component);
    },
  );
});

test('task confirmation, escape, task overlay and controls render real components', async () => {
  await capture(
    (ctx) => showTaskConfirmation(ctx, renderConfirmationTasks(goal.taskList!.tasks, 0).join('\n')),
    (component) => {
      const confirmation = component.render(80).join('\n');
      assert.match(confirmation, / done/);
      assert.match(confirmation, / skip/);
      assert.match(confirmation, / next/);
      assert.match(confirmation, / Confirm task list/);
      checkWidths('task-confirmation', component);
    },
  );
  await capture(
    (ctx) => showEscapeDialog(ctx, goal.objective),
    (component) => {
      assert.match(component.render(80).join('\n'), / Continue working/);
      checkWidths('escape', component);
    },
  );
  await capture(
    (ctx) => showTaskListOverlay(ctx, new Map([[goal.id, goal]]), goal.id),
    (component) => {
      const lines = component.render(80).join('\n');
      assert.match(lines, //);
      assert.match(lines, //);
      assert.match(lines, //);
      checkWidths('task-overlay', component);
      component.handleInput?.('a');
      checkWidths('task-overlay-all', component);
    },
  );
  await capture(
    (ctx) =>
      ctx.ui.custom(
        (tui, th, kb, done) =>
          new GoalControlsDialog(
            { loadedCommands: undefined, interruption: { isHeld: () => false } } as unknown as GoalCore,
            ctx,
            tui,
            th,
            kb,
            done,
          ),
      ),
    (component) => {
      assert.match(component.render(80).join('\n'), //);
      checkWidths('controls-list', component);
      component.handleInput?.('\r');
      checkWidths('controls-actions', component);
    },
  );
});

test('draft, tweak, notifications, creation and task details preserve their UI/model boundaries', () => {
  const uiTexts = [
    buildDraftConfirmationText({
      focus: 'goal',
      originalTopic: 'Icons',
      objective: goal.objective,
      autoContinue: true,
    }),
    buildTweakConfirmationText({
      currentObjective: 'Icons',
      newObjective: goal.objective,
      changeSummary: 'Nerd Font',
      sisyphus: false,
      tasks: goal.taskList!.tasks,
    }),
    buildGoalRunningNotification({ objective: goal.objective, sisyphus: false, autoContinue: true }),
    buildGoalRunningNotification({ objective: goal.objective, sisyphus: true, autoContinue: true }),
  ];
  for (const [i, text] of uiTexts.entries()) {
    assert.match(text, /[\ue000-\uf8ff]/u, `message ${i} must include its new icon`);
    checkWidths(`message-${i}`, new Text(text, 0, 0));
  }

  const modelTexts = [
    buildGoalCreatedReport({ objective: goal.objective, confirmed: true }),
    buildGoalTaskDetailBlock(goal),
  ];
  for (const [i, text] of modelTexts.entries()) {
    assert.doesNotMatch(text, /[\ue000-\uf8ff]|[\u{f0000}-\u{f1fff}]/u, `model text ${i} must not include UI glyphs`);
    for (const width of WIDTHS) {
      for (const line of new Text(text, 0, 0).render(width)) {
        assert.ok(visibleWidth(line) <= width, `model-message-${i}@${width} overflow`);
      }
    }
  }
  assert.match(modelTexts[0]!, /Goal created and focused/);
  assert.match(modelTexts[1]!, /\[ \]/);
  assert.match(modelTexts[1]!, /\[x\]/);
});
