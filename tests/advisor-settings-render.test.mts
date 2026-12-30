import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { ManualAdvisorProgressComponent } from "../extensions/advisor/src/commands/manual-progress.ts";
import { JevClassifierSubmenu } from "../extensions/advisor/src/ui/jev-classifier-submenu.ts";
import { JevFilterSubmenu } from "../extensions/advisor/src/ui/jev-filter-submenu.ts";
import { AdvisorSettingsSelector } from "../extensions/advisor/src/ui/settings-selector.ts";
import { TextSettingSubmenu } from "../extensions/advisor/src/ui/text-setting-submenu.ts";
import { assertBoxFits, colorTheme as theme, strip } from "./helpers/box.ts";

initTheme("dark");

const keybindings = new KeybindingsManager(TUI_KEYBINDINGS);
const tui: any = { requestRender() {} };
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const ENTER = "\r";
const ESCAPE = "\x1b";
type Panel = { render(width: number): string[]; handleInput(data: string): void };
const type = (panel: Panel, text: string) => {
  for (const char of text) panel.handleInput(char);
};
const text = (panel: Panel) => strip(panel.render(72)).join("\n");
const settle = () => new Promise((resolve) => setImmediate(resolve));

const classifier = { cost: { input: 1, output: 2 }, id: "jev-latest", provider: "typesafe" };
const registry: any = {
  classify: async () => { throw new Error(`offline ${"計画 ".repeat(40)}`); },
  findOfType: () => classifier,
  getAvailableOfType: async () => [
    classifier,
    ...Array.from({ length: 3 }, (_, i) => ({ ...classifier, id: `other-${i}-${"long-".repeat(30)}` })),
  ],
  getProviderDisplayName: () => "TypeSafe",
};

test("Advisor settings keep search, arrows and submenus inside one box", () => {
  const changes: any[] = [];
  let cancelled = 0;
  const settings = new AdvisorSettingsSelector({
    effortLevels: ["low", "high"],
    initial: {
      collapseResponses: false, completionGate: true, contextMaxChars: 1000, failureGate: true, planGate: true,
    },
    keybindings,
    modelRefs: ["p/a", "p/b"],
    onCancel: () => cancelled++,
    onChange: (value) => changes.push(value),
    presets: [{ description: "Small", label: "Small", value: 1000 }, { description: "Big", label: "Big", value: 9000 }],
    theme,
    tui,
  });
  assertBoxFits((width) => settings.render(width));
  assert.match(text(settings), /^╭─ ♡ Advisor settings ─+╮\n│ > /);
  settings.handleInput(RIGHT);
  assert.equal(changes.at(-1).contextMaxChars, 9000);

  type(settings, "zzzz");
  assertBoxFits((width) => settings.render(width));
  assert.match(text(settings), /No matching settings/);
  for (let i = 0; i < 4; i++) settings.handleInput("\x7f");

  type(settings, "custom invocation");
  settings.handleInput(ENTER);
  assert.match(text(settings), /^╭─ ♡ Custom invocation ─+╮\n/, "a submenu replaces the settings box");
  assert.doesNotMatch(text(settings), /Advisor settings/);
  assertBoxFits((width) => settings.render(width));
  type(settings, "ask first");
  settings.handleInput(ENTER);
  assert.equal(changes.at(-1).customRule, "ask first");

  type(settings, "whitelist");
  settings.handleInput(ENTER);
  assertBoxFits((width) => settings.render(width));
  assert.match(text(settings), /p\/a/);
  settings.handleInput(ESCAPE);
  assert.match(text(settings), /Advisor settings/);
  settings.handleInput(ESCAPE);
  assert.equal(cancelled, 1);
  settings.dispose();
});

test("the text setting shows a rejected value until it changes", () => {
  const closed: unknown[] = [];
  const editor = new TextSettingSubmenu({
    description: "Describe 計画 rules. ".repeat(8),
    initial: "bad",
    onCancel: (value) => closed.push(value),
    onSubmit: (value) => (value === "bad" ? { error: "Not valid. ".repeat(12) } : { value }),
    theme,
    title: "Tool policies",
    tui,
  });
  editor.handleInput(ENTER);
  assertBoxFits((width) => editor.render(width));
  assert.match(text(editor), /Not valid\./);
  assert.match(text(editor), /╰─ enter apply · esc cancel ─+╯$/);
  type(editor, "!");
  assert.doesNotMatch(text(editor), /Not valid\./);
  editor.handleInput(ENTER);
  editor.handleInput(ESCAPE);
  assert.equal(closed.length, 2);
  assert.equal(closed[1], undefined);
});

test("the Jev filter shows its state and only offers keys that work", async () => {
  const selections: unknown[] = [];
  const done: unknown[] = [];
  const open = (currentClassifier?: string) =>
    new JevFilterSubmenu({
      currentClassifier, currentValue: "Off", done: (value) => done.push(value), modelRegistry: registry,
      onSelection: (selection) => (selections.push(selection), true), theme, tui,
    });

  const unavailable = open();
  assertBoxFits((width) => unavailable.render(width));
  assert.match(text(unavailable), /Select an available authenticated classifier/);
  unavailable.handleInput(ENTER);
  assert.deepEqual(selections, [], "the filter needs a classifier");

  const filter = open("typesafe/jev-latest");
  assertBoxFits((width) => filter.render(width));
  assert.match(text(filter), /Checking selected classifier availability…/);
  assert.doesNotMatch(text(filter), /enter select/, "keys do nothing yet");
  await settle();
  assertBoxFits((width) => filter.render(width));
  assert.match(text(filter), /Filter: ○ Off[\s\S]*→ Enable the filter[\s\S]*╰─ ↑↓ move · enter select ─+╯$/);
  filter.handleInput(DOWN);
  assert.match(text(filter), /→ Done/);
  filter.handleInput(DOWN);
  filter.handleInput(ENTER);
  assert.deepEqual(selections, [{ enabled: true }]);
  assert.deepEqual(done, ["On"]);
});

test("the Jev classifier list searches, and the key entry never shows the key", async () => {
  let cancelled = 0;
  const submenu = new JevClassifierSubmenu({
    currentValue: "typesafe/jev-latest", done: () => cancelled++, keybindings, modelRegistry: registry,
    resolveStoredKey: async () => ({}), theme, tui,
  });
  assertBoxFits((width) => submenu.render(width));
  assert.match(text(submenu), /Loading Pi classifier catalog…/);
  await submenu.whenLoaded();
  assertBoxFits((width) => submenu.render(width));
  assert.match(text(submenu), /^╭─ ♡ Jev classifier ─+╮\n│ ✧ Search > /);
  assert.match(text(submenu), /Current: typesafe\/jev-latest[\s\S]*→ TypeSafe \/ jev-latest \(\$1\/\$2 per Mtok\)/);

  submenu.handleInput(ENTER);
  await settle();
  assertBoxFits((width) => submenu.render(width));
  assert.match(text(submenu), /Verification failed for typesafe\/jev-latest/);

  type(submenu, "API Key");
  assert.match(text(submenu), /→ Jev API Key…/);
  assert.doesNotMatch(text(submenu), /TypeSafe \/ jev-latest/);
  submenu.handleInput(ENTER);
  assert.match(text(submenu), /^╭─ ♡ Jev API Key ─+╮/);
  type(submenu, "s3cr3t");
  assertBoxFits((width) => {
    const lines = submenu.render(width);
    assert.doesNotMatch(lines.join(""), /s3cr3t/);
    return lines;
  });
  assert.match(text(submenu), /> ••••••█ /);
  submenu.handleInput(ESCAPE);
  assert.match(text(submenu), /♡ Jev classifier/);
  submenu.handleInput(ESCAPE);
  assert.equal(cancelled, 1);
});

test("manual Advisor progress fits every width", () => {
  const cardTheme = { ...theme, bg: (_color: string, value: string) => value };
  for (const state of [
    { phase: "preparing" },
    { phase: "active", text: "計画 answer ".repeat(20), thinking: "long thought ".repeat(20) },
    { phase: "error" },
    { phase: "complete" },
  ] as const) {
    const card = new ManualAdvisorProgressComponent("Is this 計画 safe? ".repeat(8), state, true, cardTheme);
    for (let width = 1; width <= 200; width++)
      for (const line of card.render(width)) assert.ok(visibleWidth(line) <= width, `${state.phase} at ${width}`);
  }
});
