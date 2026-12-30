import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { homedir } from "node:os";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  KeybindingsManager,
  TUI_KEYBINDINGS,
  stripTerminalSequences as strip,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { AcpUiBridge } from "../extensions/antigravity/acp/index.ts";

type Widget = string[] | ((tui: unknown, theme: unknown) => Component) | undefined;
/** Border and padding of one 80-column box row. */
const row = (text: string) => `│ ${text.padEnd(76)} │`;
const theme = {
  fg: (color: string, text: string) => `\x1b[3${color.length % 8}m${text}\x1b[39m`,
  bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
};
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const ESCAPE = "\x1b";

function assertFits(component: Component): void {
  const height = component.render(200).length;
  for (let width = 1; width <= 200; width++) {
    const lines = component.render(width);
    assert.ok(lines.length >= height, `width ${width} drops lines`);
    for (const line of lines) {
      assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
      assert.ok(!line.includes("\n"));
      if (width >= 5) {
        assert.equal(visibleWidth(line), width, `width ${width}: box edges line up`);
        assert.match(strip(line), /^[╭├│╰].*[╮┤│╯]$/);
      }
    }
  }
}

function setup(mode: "tui" | "rpc", onDialog?: (dialog: Component) => void) {
  const widgets: Widget[] = [];
  const working: Array<string | undefined> = [];
  const selects: Array<{ title: string; labels: string[] }> = [];
  const ui = new AcpUiBridge();
  ui.setContext({
    cwd: "/work/repo",
    hasUI: true,
    mode,
    ui: {
      setWidget: (_key: string, content: Widget) => widgets.push(content),
      setWorkingMessage: (message?: string) => working.push(message),
      setStatus: () => {},
      select: async (title: string, labels: string[]) => {
        selects.push({ title, labels });
        return labels[1];
      },
      custom: (factory: (...args: unknown[]) => Component) =>
        new Promise((resolve) => {
          const keybindings = new KeybindingsManager(TUI_KEYBINDINGS);
          onDialog?.(factory({ requestRender() {} }, theme, keybindings, resolve));
        }),
    },
  } as unknown as ExtensionContext);
  const panel = () => {
    const widget = widgets.at(-1);
    assert.ok(typeof widget === "function", "TUI widget is a component factory");
    return widget({}, theme);
  };
  return { ui, widgets, working, selects, panel };
}

const LONG_PATH = `${homedir()}/patchhunt/${"nested/".repeat(20)}wdt_functions.php`;
const LONG_COMMAND = `python3 -c "${"print(1); ".repeat(60)}" && echo 完了`;

// --- Live panel ---
{
  const { ui, widgets, working, panel } = setup("tui");
  for (let i = 0; i < 8; i++) {
    ui.onToolCall({ toolCallId: `t${i}`, title: `Tool ${i}`, status: "completed" });
  }
  ui.onToolCall({ toolCallId: "file", title: `File ${LONG_PATH}`, status: "completed", locations: [{ path: LONG_PATH }] });
  ui.onToolCall({ toolCallId: "read", title: "Read", status: "failed", locations: [{ path: LONG_PATH, line: 7 }] });
  ui.onToolCall({ toolCallId: "local", title: "Edit", status: "completed", locations: [{ path: "/work/repo/src/a.ts" }] });
  ui.onToolCall({ toolCallId: "cmd", title: LONG_COMMAND, status: "in_progress" });
  ui.onPlan([
    { content: "計画 ".repeat(60), status: "completed" },
    ...Array.from({ length: 5 }, (_, i) => ({ content: `step ${i}` })),
  ]);
  assertFits(panel());

  const lines = panel().render(80).map((line) => strip(line));
  assert.match(lines[0], /^╭─ ♡ Antigravity ACP plan · 1\/6 done ─+╮$/);
  assert.match(lines[5], /^├─ ✧ Antigravity ACP · 12 tools · 1 running ─+┤$/);
  assert.match(lines[12], /^╰─ ✿ ─+╯$/);
  assert.equal(lines.length, 1 + 4 + 1 + 6 + 1, "at most four plan entries and six tools");
  assert.match(lines[8], /✓ File ~?.*….*wdt_functions\.php │$/, "path is named once and keeps its file name");
  assert.match(lines[9], /✗ Read {2}~\/patch.*….*wdt_functions\.php:7 │$/);
  assert.equal(lines[10], row("✓ Edit  src/a.ts"));
  assert.match(lines[11], /^│ ✿ python3 .*… +│$/);
  assert.ok(visibleWidth(working.at(-1) ?? "") <= "✿ Antigravity ACP: ".length + 40);
  assert.match(working.at(-1) ?? "", /^✿ Antigravity ACP: python3 /);

  ui.clearTurn();
  assert.equal(widgets.at(-1), undefined);
  ui.onPlan([]);
  assert.equal(widgets.at(-1), undefined, "nothing to show installs no widget");
}

// --- RPC hosts get plain, bounded lines ---
{
  const { ui, widgets, working } = setup("rpc");
  ui.onToolCall({ toolCallId: "read", title: "Read\x1b[31m", locations: [{ path: LONG_PATH }] });
  const lines = widgets.at(-1);
  assert.ok(Array.isArray(lines));
  assert.ok(lines.every((line) => visibleWidth(line) <= 78 && !line.includes("\x1b")));
  assert.equal(lines[0], "Antigravity ACP · 1 tool · 1 running");
  assert.match(lines[1], /^ {2}● Read \[31m {2}~\/patch.*wdt_functions\.php$/);
  assert.equal(working.at(-1), "Antigravity ACP: Read [31m");
}

// --- Permission dialog ---
const request = {
  sessionId: "s",
  toolCall: { title: "Run shell command", locations: [{ path: LONG_PATH }], rawInput: { command: LONG_COMMAND } },
  options: [
    { optionId: "once", name: "Allow", kind: "allow_once" },
    { optionId: "always", name: "Allow", kind: "allow_always" },
    { optionId: "no", name: "Deny", kind: "reject_once" },
  ],
};
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });
const cancelled = { outcome: { outcome: "cancelled" } };

for (const [keys, expected] of [
  [[ENTER], selected("once")],
  [[DOWN, ENTER], selected("always")],
  [[UP, ENTER], selected("no")],
  [["x", DOWN, UP, ENTER], selected("once")],
  [[DOWN, ESCAPE], cancelled],
] as const) {
  const { ui } = setup("tui", (dialog) => keys.forEach((key) => dialog.handleInput?.(key)));
  assert.deepEqual(await ui.requestPermission(request, { autoApprove: false }), expected);
}

{
  let dialog: Component | undefined;
  const { ui, selects } = setup("tui", (shown) => (dialog = shown));
  const controller = new AbortController();
  const pending = ui.requestPermission(request, { autoApprove: false, signal: controller.signal });
  assert.ok(dialog);
  assertFits(dialog);
  const lines = dialog.render(80).map((line) => strip(line));
  assert.match(lines[0], /^╭─ ♡ Antigravity ACP permission ─+╮$/);
  assert.match(lines[2], /^│ ~\/patch.*….*wdt_functions\.php │$/);
  assert.match(lines[4], /… \+\d+ lines +│$/, "a shortened command says how much is hidden");
  assert.equal(lines[6], row("→ Allow"));
  assert.equal(lines[8], row("  Deny"));
  assert.match(lines[9], /^╰─ up\/down move · enter select · escape cancel ─+╯$/);
  assert.equal(lines.length, 10);
  controller.abort();
  assert.deepEqual(await pending, cancelled);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);

  dialog = undefined;
  assert.deepEqual(await ui.requestPermission(request, { autoApprove: false, signal: controller.signal }), cancelled);
  assert.equal(dialog, undefined, "an aborted request opens no dialog");
  assert.deepEqual(await ui.requestPermission(request, { autoApprove: true }), selected("once"));
  assert.equal(selects.length, 0);
}

{
  let dialog: Component | undefined;
  const { ui } = setup("tui", (shown) => (dialog = shown));
  const controller = new AbortController();
  const toolCall = { title: "npm run bu…", rawInput: { command: "npm run build" } };
  const pending = ui.requestPermission({ ...request, toolCall }, { autoApprove: false, signal: controller.signal });
  assert.equal(dialog?.render(80).filter((line) => line.includes("npm run")).length, 1, "command shown once");
  controller.abort();
  await pending;
}

{
  const { ui, selects } = setup("rpc");
  const options = [request.options[0], request.options[2]];
  assert.deepEqual(await ui.requestPermission({ ...request, options }, { autoApprove: false }), selected("no"));
  const title = selects[0].title.split("\n");
  assert.equal(title[0], "Antigravity ACP permission: Run shell command");
  assert.ok(title.length === 3 && title.every((line) => visibleWidth(line) <= 120));
}
