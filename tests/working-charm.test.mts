import assert from "node:assert/strict";
import { test } from "node:test";

import { charmSpinnerFrames } from "../extensions/shared/ui/index.ts";

test("charm spinner cycles non-empty colored frames that bloom and settle", () => {
  const paint = (color: string, text: string) => `<${color}>${text}</>`;
  const frames = charmSpinnerFrames({ fg: paint, bold: (t) => `*${t}*` });
  assert.ok(frames.length >= 4, "needs enough frames to read as motion");
  assert.ok(frames.every((f) => f.length > 0), "no blank frame");
  // peak is the bold accent flower; it returns to the dim speck so the loop breathes.
  assert.ok(frames.some((f) => f.includes("<accent>") && f.includes("*")), "has an accent peak");
  assert.ok(frames[0].includes("<dim>"), "starts from the quiet speck");
});
