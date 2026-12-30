import assert from "node:assert/strict";
import test from "node:test";
import { CURSOR_MARKER, KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { ManualAdvisorDialog } from "../extensions/advisor/src/ui/manual-dialog.ts";
import { SearchableModelMultiSelector } from "../extensions/advisor/src/ui/model-multi-selector.ts";
import { SearchableModelSelector } from "../extensions/advisor/src/ui/model-selector.ts";
import { assertBoxFits, colorTheme as theme, strip } from "./helpers/box.ts";

const keybindings = new KeybindingsManager(TUI_KEYBINDINGS);
const tui: any = { requestRender() {}, terminal: { rows: 40, columns: 80 } };
const DOWN = "\x1b[B";
const UP = "\x1b[A";
const ENTER = "\r";
const ESCAPE = "\x1b";
const TAB = "\t";
const models = [
  ...Array.from({ length: 14 }, (_, i) => `provider/model-${String(i).padStart(2, "0")}`),
  `gateway/${"nested-".repeat(20)}final-id`,
];
const type = (component: { handleInput(data: string): void }, text: string) => {
  for (const char of text) component.handleInput(char);
};

test("the model picker is a box with a cursor, the current model and a position", () => {
  const picked: string[] = [];
  let cancelled = 0;
  const picker = new SearchableModelSelector({
    allOptions: models,
    currentOption: "provider/model-03",
    keybindings,
    onCancel: () => cancelled++,
    onSelect: (value) => picked.push(value),
    theme,
    title: "Select Advisor Model",
    tui,
  });
  picker.focused = true;
  const lines = () => strip(picker.render(72));

  assertBoxFits((width) => picker.render(width));
  assert.ok(picker.render(72)[1]!.includes(CURSOR_MARKER), "the search input keeps the hardware cursor");
  assert.match(lines()[0]!, /^╭─ ♡ Select Advisor Model · 1\/15 ─+╮$/);
  assert.match(lines()[1]!, /^│ ✧ Search > /);
  assert.match(lines()[3]!, /^│ → ✓ provider\/model-03 /);
  assert.match(lines()[4]!, /^│ {5}provider\/model-00 /);
  assert.equal(lines().length, 14, "ten models are visible at once");
  assert.match(lines().at(-1)!, /^╰─ ↑↓ move · enter select · esc cancel ─+╯$/);

  picker.handleInput(UP);
  assert.match(lines()[0]!, /· 15\/15 /);
  assert.match(lines().at(-2)!, /→ {3}gateway\/.*….*final-id │$/, "a long model keeps the end of its ID");
  assertBoxFits((width) => picker.render(width));

  type(picker, "zzzz");
  assert.match(lines().join("\n"), /· 0\/0 [\s\S]*No matching models found\./);
  assertBoxFits((width) => picker.render(width));
  picker.handleInput(ENTER);
  assert.deepEqual(picked, [], "enter does nothing without a match");
  for (let i = 0; i < 4; i++) picker.handleInput("\x7f");
  type(picker, "model-07");
  picker.handleInput(ENTER);
  assert.deepEqual(picked, ["provider/model-07"]);
  picker.handleInput(ESCAPE);
  assert.equal(cancelled, 1);
});

test("the multi picker marks toggled models and counts them", () => {
  let applied: string[] | undefined;
  const picker = new SearchableModelMultiSelector({
    allOptions: ["p/b", "p/a", "p/c"],
    currentOptions: ["p/a"],
    keybindings,
    multiSelect: true,
    onCancel() {},
    onSelect: (values) => (applied = values),
    theme,
    title: "Models",
    tui,
  });
  picker.handleInput(DOWN);
  picker.handleInput(DOWN);
  picker.handleInput(" ");
  const lines = strip(picker.render(72));
  assert.match(lines[0]!, /^╭─ ♡ Models · 3\/3 · 2 selected ─+╮$/);
  assert.match(lines[3]!, /^│ {3}✓ p\/a /);
  assert.match(lines[4]!, /^│ {3}○ p\/b /);
  assert.match(lines[5]!, /^│ → ✓ p\/c /);
  assert.match(lines.at(-1)!, /space toggle · enter apply · esc cancel/);
  assertBoxFits((width) => picker.render(width));
  picker.handleInput(ENTER);
  assert.deepEqual(applied, ["p/a", "p/c"]);
});

test("Ask Advisor shows focus, Git levels and buttons inside one box", () => {
  const submitted: unknown[] = [];
  let cancelled = 0;
  const open = (initialMessage: string) => {
    const dialog = new ManualAdvisorDialog({
      gitContext: "full",
      initialMessage,
      keybindings,
      onCancel: () => cancelled++,
      onSubmit: (request) => submitted.push(request),
      theme,
      tui,
    });
    dialog.focused = true;
    return dialog;
  };
  const dialog = open("Is this 計画 safe? ".repeat(8));
  const text = () => strip(dialog.render(72)).join("\n");

  assertBoxFits((width) => dialog.render(width));
  assert.ok(dialog.render(72).some((line) => line.includes(CURSOR_MARKER)), "the editor keeps the hardware cursor");
  assert.match(text(), /^╭─ ♡ Ask Advisor ─+╮\n│ ▸ Message for Advisor \(optional\)/);
  assert.match(text(), /├─ ✧ Git repository context · max: Full ─+┤/);
  assert.match(text(), /╰─ enter submit · shift\+enter newline · tab focus · esc cancel ─+╯$/);

  dialog.handleInput(TAB);
  dialog.handleInput(DOWN);
  assertBoxFits((width) => dialog.render(width));
  assert.ok(!dialog.render(72).some((line) => line.includes(CURSOR_MARKER)));
  assert.match(text(), /├─ ▸ Git repository context/);
  assert.match(text(), /○ Full — summary plus patch/);
  assert.match(text(), /▸ ● Summary — changed paths and status/);

  dialog.handleInput(TAB);
  assertBoxFits((width) => dialog.render(width));
  assert.match(text(), /▸ \[Submit\] {4}\[Cancel\]/);
  dialog.handleInput("\x1b[C");
  assert.match(text(), /\[Submit\] {2}▸ \[Cancel\]/);
  dialog.handleInput("\x1b[D");
  dialog.handleInput(ENTER);
  assert.equal((submitted[0] as { gitContext: string }).gitContext, "summary");

  open("").handleInput(ESCAPE);
  assert.equal(cancelled, 1);
  assert.equal(submitted.length, 1);
});

test("a narrow Ask Advisor keeps every button and the cancel hint", () => {
  const dialog = new ManualAdvisorDialog({
    gitContext: "off", keybindings, onCancel() {}, onSubmit() {}, theme, tui,
  });
  const lines = strip(dialog.render(40));
  assert.ok(lines.some((line) => line.includes("[Submit]") && line.includes("[Cancel]")));
  assert.match(lines.at(-1)!, /enter submit · esc cancel/);
  assert.ok(lines.every((line) => visibleWidth(line) === 40));
});
