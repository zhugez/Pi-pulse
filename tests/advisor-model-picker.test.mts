import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerModelCommands } from "../extensions/advisor/src/commands/model-commands.ts";
import { selectAdvisorModels } from "../extensions/advisor/src/commands/model-picker.ts";
import { modelRefs, setAdvisorRef } from "../extensions/advisor/src/config/state.ts";
import { resetConfigCache } from "../extensions/advisor/src/config/storage.ts";
import { advisorFallbackModelItem } from "../extensions/advisor/src/ui/settings-items/model-items.ts";

const theme: any = { fg: (_: string, text: string) => text, bold: (text: string) => text };
const keybindings: any = { matches: () => false };
const tui: any = { requestRender() {} };
const rows = (component: any): string => component.render(100).join("\n");

test("the fallback list leaves out the Advisor model that was just selected", async () => {
  const screens: string[] = [];
  const ctx: any = {
    hasUI: true,
    modelRegistry: { getAvailable: () => ["one", "two", "two"].map((id) => ({ provider: "p", id })) },
    ui: {
      select: async (_title: string, choices: string[]) => choices[0],
      custom: (build: any) =>
        new Promise((resolve) => {
          const component = build(tui, theme, keybindings, resolve);
          screens.push(rows(component));
          component.handleInput("\r");
        }),
    },
  };
  const selection = await selectAdvisorModels(ctx, {
    advisor: "p/two", advisorEffort: undefined, advisorFallbackModel: "p/two",
    executor: "", executorEffort: undefined, selectAdvisor: true, selectExecutor: true, selectFallback: true,
  });
  assert.equal(selection?.advisor, "p/two");
  assert.equal(selection?.advisorFallbackModel, undefined);
  assert.equal(screens.length, 3);
  assert.equal(screens[1]!.split("p/two").length, 2, "each model is listed once");
  assert.match(screens[2]!, /p\/one/);
  assert.doesNotMatch(screens[2]!, /p\/two/);
});

test("the fallback setting leaves out the configured Advisor model", (t) => {
  const saved = modelRefs.advisor;
  t.after(() => setAdvisorRef(saved ?? ""));
  setAdvisorRef("p/two");
  const item = advisorFallbackModelItem({} as any, ["p/one", "p/two"], keybindings, theme, tui);
  const screen = rows(item.submenu!("", () => {}));
  assert.match(screen, /p\/one/);
  assert.doesNotMatch(screen, /p\/two/);
});

/** Runs /advisor-models. Each step names a menu row and the model to pick; undefined cancels the picker. */
async function menu(t: test.TestContext, config: object, steps: [string, string | undefined][], pending?: string) {
  const dir = mkdtempSync(join(tmpdir(), "advisor-menu-"));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  resetConfigCache();
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    resetConfigCache();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, "advisor.json");
  writeFileSync(file, JSON.stringify(config));
  let handler: any;
  const runtime: any = {
    pi: { registerCommand: (name: string, command: any) => { if (name === "advisor-models") handler = command.handler; } },
    pendingExecutorModelRef: pending,
    updateSameModelNotice() {},
  };
  registerModelCommands(runtime);
  const menus: string[][] = [];
  const notes: string[] = [];
  let pickers = 0;
  let step: [string, string | undefined] | undefined;
  await handler("", {
    cwd: dir,
    hasUI: true,
    isProjectTrusted: () => false,
    modelRegistry: { getAvailable: () => ["one", "two", "three"].map((id) => ({ provider: "p", id })) },
    ui: {
      notify: (text: string) => notes.push(text),
      select: async (title: string, choices: string[]) => {
        if (title !== "Advisor models") return "high";
        menus.push(choices);
        step = steps.shift();
        return step && choices.find((row) => row.startsWith(step![0]));
      },
      custom: async () => { pickers++; return step![1]; },
    },
  });
  return { saved: JSON.parse(readFileSync(file, "utf8")), menus, notes, pickers, runtime };
}

const configured = { executor: "p/one", executorEffort: "low", advisor: "p/two", advisorEffort: "low", advisorFallbackModel: "p/three" };

test("the menu asks for one model and changes only that role", async (t) => {
  const advisor = await menu(t, configured, [["Advisor", "p/one"]], "p/three");
  assert.equal(advisor.pickers, 1);
  assert.deepEqual(advisor.saved, { ...configured, advisor: "p/one", advisorEffort: "high" });
  assert.equal(advisor.runtime.pendingExecutorModelRef, "p/three", "the session model choice is kept");
  assert.match(advisor.menus[1]![1]!, /p\/one · high/);

  const executor = await menu(t, configured, [["Executor", "p/three"]]);
  assert.deepEqual(executor.saved, { ...configured, executor: "p/three", executorEffort: "high" });

  const fallback = await menu(t, configured, [["Fallback", "p/one"]]);
  assert.deepEqual(fallback.saved, { ...configured, advisorFallbackModel: "p/one" });
});

test("the menu saves nothing when a picker or the menu is cancelled", async (t) => {
  const result = await menu(t, configured, [["Advisor", undefined]]);
  assert.deepEqual(result.saved, configured);
  assert.equal(result.menus.length, 2, "cancelling a picker returns to the menu");
  assert.deepEqual(result.notes, []);
});

test("choosing the fallback model as the Advisor turns the fallback off", async (t) => {
  const { saved } = await menu(t, configured, [["Advisor", "p/three"]]);
  assert.equal(saved.advisor, "p/three");
  assert.equal("advisorFallbackModel" in saved, false);
});

test("the Executor can be changed before an Advisor is configured", async (t) => {
  const { saved, menus } = await menu(t, {}, [["Executor", "p/one"]]);
  assert.match(menus[0]![1]!, /Not configured/);
  assert.deepEqual(saved, { executor: "p/one", executorEffort: "high" });
});
