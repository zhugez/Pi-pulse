import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CURSOR_MARKER } from '@earendil-works/pi-tui';
import { runGoalQuestionnaire } from '../extensions/goal/goal-questionnaire.ts';
import type { GoalRecord } from '../extensions/goal/goal-record.ts';
import { buildGoalStatusText } from '../extensions/goal/goal-status.ts';
import { showTaskConfirmation } from '../extensions/goal/goal-task-confirmation.ts';
import { GoalControlsDialog } from '../extensions/goal/widgets/goal-controls-dialog.ts';
import { showEscapeDialog } from '../extensions/goal/widgets/goal-escape-dialog.ts';
import { GoalWidgetComponent, type GoalWidgetOptions } from '../extensions/goal/widgets/goal-widget.ts';
import { showTaskListOverlay } from '../extensions/goal/widgets/task-list-overlay.ts';
import { assertBoxFits, colorTheme, strip } from './helpers/box.ts';

const theme = { ...colorTheme, bg: (_color: string, text: string) => `\x1b[44m${text}\x1b[49m` };
const DOWN = '\x1b[B';
const ENTER = '\r';
const ESCAPE = '\x1b';
const TAB = '\t';
const at = new Date(0).toISOString();

const goal = {
  id: 'goal-1',
  objective: 'Ship the pastel 完了 terminal interface',
  status: 'active',
  autoContinue: true,
  sisyphus: false,
  tokenBudget: 50_000,
  currentTaskId: 't2',
  usage: { activeSeconds: 754, tokensUsed: 18_200 },
  createdAt: at,
  updatedAt: at,
  taskList: {
    blockCompletion: true,
    proposedAt: at,
    tasks: [
      { id: 't1', title: 'Share the box kit', status: 'complete' },
      {
        id: 't2',
        title: 'Redesign the dialogs',
        status: 'pending',
        subtasks: [
          { id: 't2.1', title: 'Escape dialog', status: 'complete' },
          { id: 't2.2', title: `Overlay ${'計画 '.repeat(40)}`, status: 'pending' },
        ],
      },
      { id: 't3', title: 'Retired step', status: 'skipped' },
    ],
  },
} as unknown as GoalRecord;

type Dialog = { render(width: number): string[]; handleInput(data: string): void; focused?: boolean };

/** Open a dialog in a TUI context and return what it resolves with after `inspect` drives it. */
async function drive(open: (ctx: any) => Promise<any>, inspect: (dialog: Dialog) => unknown, rows = 60): Promise<any> {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-goal-ui-'));
  const tui = {
    terminal: { rows, columns: 72 },
    getShowHardwareCursor: () => false,
    setShowHardwareCursor() {},
    requestRender() {},
  };
  const custom = (factory: any) =>
    new Promise((resolve) => {
      void inspect(factory(tui, theme, { matches: () => false }, resolve));
    });
  try {
    return await open({ cwd, hasUI: true, mode: 'tui', ui: { theme, setWorkingVisible() {}, custom } });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const widget = (options: Partial<GoalWidgetOptions>) =>
  new GoalWidgetComponent({ theme, tui: { requestRender() {} } as any, getGoal: () => goal as any, ...options });

test('the goal widget is a box with progress and budget chips', () => {
  const lines = strip(widget({}).render(72));
  assert.match(lines[0]!, /^╭─ ✿ Goal · Ship the pastel 完了 terminal interface ─+╮$/);
  assert.match(lines.join('\n'), /│ Budget \[██░░░░\] 18\.2K \/ 50K · 36%/);
  assert.match(lines.join('\n'), /├─ ✧ Tasks · 2\/3 done ─+ \[████░░\] · Sub 1\/2 \[██░\] ─┤/);
  assert.match(lines.at(-1)!, /^╰─ Ctrl\+Shift\+T: expand tasks ─+ Ctrl\+Shift\+A: toggle auditor \S ─╯$/);
});

test('every goal widget state fits its width', () => {
  const audit = { recentOutput: ['reading 完了 files'], phase: 'running', elapsedMs: 61_000, percentage: 40, currentTool: 'read' };
  const states: Partial<GoalWidgetOptions>[] = [
    {},
    { getExpanded: () => true },
    { getGoal: () => ({ ...goal, status: 'paused', pauseReason: 'waiting 完了 '.repeat(20) }) as any },
    { getGoal: () => ({ ...goal, status: 'complete' }) as any },
    { getGoal: () => null, getOpenGoalCount: () => 2 },
    { getAuditorProgress: () => audit as any, getExpanded: () => true },
    { getAuditResult: () => ({ verdict: 'approved', report: 'All good' }) },
    { getAuditResult: () => ({ verdict: 'disapproved', report: 'Missing tests '.repeat(20) }) },
  ];
  for (const state of states) assertBoxFits((width) => widget(state).render(width));
  assert.match(strip(widget(states[3]!).render(72))[0]!, /♡ Goal/);
});

test('goal status stays plain text', () => {
  const text = buildGoalStatusText({ goal, focused: true, otherOpenGoals: 0 });
  assert.ok(!text.includes('\x1b'));
  assert.match(text, /^╭─ ✿ Goal · /);
});

test('the task overlay shows progress, moves the cursor and toggles tasks', async () => {
  const toggled: string[] = [];
  const onToggleTask = async (_goalId: string, taskId: string) => (toggled.push(taskId), { ok: true });
  await drive(
    (ctx) => showTaskListOverlay(ctx, new Map([[goal.id, goal]]), goal.id, { onToggleTask }),
    async (overlay) => {
      assertBoxFits((width) => overlay.render(width), 90);
      const lines = strip(overlay.render(72));
      assert.match(lines[0]!, /^╭─ ♡ Tasks · current goal · 5 tasks ─+╮$/);
      assert.match(lines.at(-1)!, /^╰─ ↑↓\/jk scroll · enter toggle task · a show all · esc close ─+╯$/);
      const selected = () => overlay.render(72).filter((line) => line.includes(theme.fg('accent', 'Redesign the dialogs')));
      assert.equal(selected().length, 0);
      overlay.handleInput(DOWN);
      assert.equal(selected().length, 1);
      overlay.handleInput(ENTER);
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(toggled, ['t2']);
      overlay.handleInput('a');
      assert.match(strip(overlay.render(72))[0]!, /Tasks · 1 goal · 5 tasks/);
      overlay.handleInput(ESCAPE);
    },
  );
});

test('a long task overlay scrolls to its end', async () => {
  const tasks = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, title: `Step ${i}`, status: 'pending' }));
  const long = { ...goal, taskList: { ...goal.taskList, tasks } } as unknown as GoalRecord;
  await drive(
    (ctx) => showTaskListOverlay(ctx, new Map([[long.id, long]]), long.id),
    (overlay) => {
      assert.match(strip(overlay.render(72)).at(-2)!, /^│ \uf0d7 37 more lines/);
      overlay.handleInput('\x1b[F');
      const lines = strip(overlay.render(72));
      assert.match(lines[1]!, /^│ \uf0d8 37 more lines/);
      assert.match(lines.at(-2)!, /Step 59/);
      assertBoxFits((width) => overlay.render(width), 90);
      overlay.handleInput(ESCAPE);
    },
  );
});

test('the audit and task list dialogs keep their defaults and cancel choices', async () => {
  const escape = (keys: string[]) =>
    drive(
      (ctx) => showEscapeDialog(ctx, `${goal.objective}\nsecond line`),
      (dialog) => {
        assertBoxFits((width) => dialog.render(width), 64);
        const lines = strip(dialog.render(72));
        assert.match(lines[0]!, /^╭─ ✿ Audit interrupted · continue = default ─+╮$/);
        assert.match(lines.at(-1)!, /continue working ─+╯$/);
        for (const key of keys) dialog.handleInput(key);
      },
    );
  assert.equal(await escape([ENTER]), 'continue_working');
  assert.equal(await escape([DOWN, ENTER]), 'complete_without_audit');
  assert.equal(await escape([DOWN, ESCAPE]), 'continue_working');

  const body = Array.from({ length: 20 }, (_, i) => `task ${i} 完了 ${'long '.repeat(20)}`).join('\n');
  const confirm = (keys: string[]) =>
    drive(
      (ctx) => showTaskConfirmation(ctx, body),
      (dialog) => {
        assertBoxFits((width) => dialog.render(width), 64);
        assert.match(strip(dialog.render(72)).join('\n'), /♡ Task list confirmation[\s\S]*… \+4 more lines[\s\S]*✧ Use this list\?/);
        for (const key of keys) dialog.handleInput(key);
      },
    );
  assert.deepEqual(await confirm([ENTER]), { decision: 'confirm' });
  assert.deepEqual(await confirm([DOWN, ENTER]), { decision: 'cancel' });
  assert.deepEqual(await confirm([ESCAPE]), { decision: 'cancel' });
});

const context = [
  '─── Draft Details ───',
  '│   Mode: Normal goal',
  '│   Auto-continue: yes',
  '─── Proposed Goal ───',
  `│   ${'Ship 完了 '.repeat(30)}`,
  '┌─ TASKS ─────────┐',
  '[ ] next: Pending',
  '└─────────────────┘',
].join('\n');
const questions = [
  { id: 'confirm', question: 'Confirm this goal?', context, options: ['Confirm', 'Keep chatting'], recommended: 0 },
  { id: 'notes', question: 'Anything else?', options: [] },
];

test('the questionnaire answers, edits and submits inside one box', async () => {
  const result = await drive(
    (ctx) => runGoalQuestionnaire(ctx, questions as any, { defaultEnabled: true }),
    (dialog) => {
      dialog.focused = true;
      assertBoxFits((width) => dialog.render(width));
      const lines = strip(dialog.render(72));
      assert.match(lines[0]!, /^╭─ ✿ Goal question · 1\/2 ─+╮$/);
      assert.match(lines.join('\n'), /│ ✧ Draft Details ─+ │\n│ {3}Mode: Normal goal +│/);
      assert.match(lines.join('\n'), /│ ✧ TASKS ─+ │/);
      assert.doesNotMatch(lines.join('\n'), /[┌└]/);
      assert.match(lines.at(-1)!, /cancel ─+╯$/);
      dialog.handleInput('a');
      dialog.handleInput(ENTER);
      assert.ok(dialog.render(72).join('').includes(CURSOR_MARKER), 'the answer editor keeps the hardware cursor');
      assertBoxFits((width) => dialog.render(width));
      dialog.handleInput('hi');
      dialog.handleInput(ENTER);
      assert.match(strip(dialog.render(72))[0]!, /♡ Ready to submit/);
      assertBoxFits((width) => dialog.render(width));
      dialog.handleInput(TAB);
      dialog.handleInput('\x1b[Z');
      dialog.handleInput(ENTER);
    },
  );
  assert.equal(result.cancelled, false);
  assert.equal(result.auditorEnabled, false);
  assert.deepEqual(result.answers.map((answer: any) => answer.answer), ['Confirm', 'hi']);
});

test('a questionnaire taller than the terminal keeps its options or scrolls', async () => {
  const cancelled = await drive(
    (ctx) => runGoalQuestionnaire(ctx, questions as any),
    (dialog) => {
      assertBoxFits((width) => dialog.render(width));
      const lines = strip(dialog.render(72));
      assert.ok(lines.length <= 14);
      assert.match(lines.join('\n'), /Confirm this goal\?[\s\S]*1\. Confirm[\s\S]*2\. Keep chatting/);
      dialog.handleInput(ESCAPE);
    },
    18,
  );
  assert.equal(cancelled.cancelled, true);

  const options = Array.from({ length: 30 }, (_, i) => `Option ${i + 1}`);
  await drive(
    (ctx) => runGoalQuestionnaire(ctx, [{ id: 'pick', question: 'Pick one', options, allowCustom: false }] as any),
    (dialog) => {
      assert.match(strip(dialog.render(72)).at(-1)!, /^╰─ … \+\d+ more · PgUp\/PgDn scroll ─+╯$/);
      for (let i = 0; i < 29; i++) dialog.handleInput(DOWN);
      const lines = strip(dialog.render(72));
      assert.equal(lines.length, 14);
      assert.match(lines[0]!, /^╭─ ▲ \d+ more ─+╮$/);
      assert.match(lines.at(-2)!, /30\. Option 30/);
      assertBoxFits((width) => dialog.render(width));
      dialog.handleInput(ESCAPE);
    },
    18,
  );
});

test('goal controls fit every view and keep the selection visible in short terminals', async () => {
  for (const rows of [12, 60]) {
    const core = { loadedCommands: undefined, interruption: { isHeld: () => false } } as any;
    const result = await drive(
      (ctx) =>
        ctx.ui.custom((tui: any, th: any, keymap: any, done: any) => new GoalControlsDialog(core, ctx, tui, th, keymap, done)),
      (dialog) => {
        const text = () => strip(dialog.render(72)).join('\n');
        assertBoxFits((width) => dialog.render(width), 102);
        assert.match(text(), /^╭─ ♡ Goal controls · This project ─+╮/);
        assert.match(text(), /├─ ✧ About ─+ 1\/\d+ · Source: Default ─┤/);
        assert.match(text(), /╰─ ↑↓ move · Enter edit · Tab tabs · Ctrl\+S scope · .*Esc back ─+╯$/);
        const { length } = dialog.render(72);
        assert.ok(length <= Math.max(12, rows - 7));
        dialog.handleInput('zzz');
        assert.match(text(), /No matching controls\./);
        assert.equal(dialog.render(72).length, length, 'filtering does not resize the dialog');
        dialog.handleInput(ESCAPE);
        dialog.handleInput(ENTER);
        for (let i = 0; i < 9; i++) dialog.handleInput(DOWN);
        assert.match(text(), /\uf054 Back/);
        assertBoxFits((width) => dialog.render(width), 102);
        dialog.handleInput(ENTER);
        dialog.handleInput(ENTER);
        dialog.handleInput(ENTER);
        assert.match(text(), /Command paths[\s\S]*Enter save · Esc cancel/);
        assertBoxFits((width) => dialog.render(width), 102);
        for (let i = 0; i < 3; i++) dialog.handleInput(ESCAPE);
      },
      rows,
    );
    assert.equal(result, undefined);
  }
});
