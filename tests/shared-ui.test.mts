import assert from "node:assert/strict";
import { homedir } from "node:os";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  boxEdge,
  boxHints,
  boxTitle,
  ellipsize,
  PLAIN_THEME,
  renderBox,
  shortPath,
  statusIcon,
  wrapLimited,
} from "../extensions/shared/ui/index.ts";
import { assertBoxFits, colorTheme, strip } from "./helpers/box.ts";

test("text helpers stay within their width", () => {
  const text = "計画 src/components/deeply/nested/file.ts";
  for (let width = 0; width <= 60; width++) {
    for (const share of [0, 1 / 3, 1]) assert.ok(visibleWidth(ellipsize(text, width, share)) <= width);
  }
  assert.equal(ellipsize("abcdefghij", 7, 1 / 3), "ab…ghij");
  assert.equal(ellipsize("abcdefghij", 7), "abcdef…");
  assert.deepEqual(wrapLimited("a b c d", 1, 9), ["a", "b", "c", "d"]);
  assert.deepEqual(wrapLimited("alpha beta gamma delta", 14, 1), ["alph… +1 lines"]);
  assert.equal(shortPath("/work/repo/src/a.ts", "/work/repo"), "src/a.ts");
  assert.equal(shortPath("/work/repository/a.ts", "/work/repo"), "/work/repository/a.ts");
  assert.equal(shortPath(`${homedir()}/x/a.ts`), "~/x/a.ts");
});

test("key hints drop from the middle and keep cancel", () => {
  const hints = ["enter submit", "tab focus", "esc cancel"];
  assert.equal(boxHints(hints, 80), "enter submit · tab focus · esc cancel");
  assert.equal(boxHints(hints, 40), "enter submit · esc cancel");
  assert.equal(boxHints(hints, 10), "esc cancel");
});

test("boxes fit every width and plain output carries no color", () => {
  const sections = (theme: typeof PLAIN_THEME) => [
    { label: boxTitle("♡", "計画 Title", theme), rows: [theme.fg("accent", "long 完了 ".repeat(30)), ""] },
    { label: boxTitle("✧", "Second", theme), rows: [] },
  ];
  assertBoxFits((width) => renderBox(sections(colorTheme), "✿", width, colorTheme, "borderMuted"));
  assert.deepEqual(renderBox([{ label: boxTitle("♡", "Hi", PLAIN_THEME), rows: ["row"] }], "✿", 14, PLAIN_THEME, "border"), [
    "╭─ ♡ Hi ─────╮",
    "│ row        │",
    "╰─ ✿ ────────╯",
  ]);
  assert.deepEqual(
    strip(renderBox(sections(colorTheme), "✿", 30, colorTheme, "border")).filter((line) => line.startsWith("├")),
    ["├─ ✧ Second ─────────────────┤"],
  );
});

test("a border badge stays at the right end and gives way to the label", () => {
  const edge = (width: number) => boxEdge(["╭", "╮"], "A long title", width, PLAIN_THEME, "border", "3/4");
  assert.equal(edge(30), "╭─ A long title ─────── 3/4 ─╮");
  assert.match(strip([edge(22)])[0]!, /^╭─ A long ti… ─ 3\/4 ─╮$/);
  assert.doesNotMatch(edge(18), /3\/4/);
  assertBoxFits((width) => renderBox([{ label: "計画 title", rows: [], badge: "3/4" }], "✿", width, colorTheme, "border"));
});

test("each status has its own icon", () => {
  const icons = ["completed", "failed", "running", "pending"].map((status) => statusIcon(status, colorTheme)[0]);
  assert.deepEqual(icons, ["✓", "✗", "✿", "○"]);
  assert.equal(statusIcon("running", PLAIN_THEME)[0], "●");
});
