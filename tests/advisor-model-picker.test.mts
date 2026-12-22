import assert from "node:assert/strict";
import test from "node:test";
import { selectAdvisorModels } from "../extensions/advisor/src/commands/model-picker.ts";
import { modelRefs, setAdvisorRef } from "../extensions/advisor/src/config/state.ts";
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
    executor: "", executorEffort: undefined, selectAdvisor: true, selectExecutor: true,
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
