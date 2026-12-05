import { goalEventMessageId } from "../goal-format.ts";
import type { GoalRecord } from "../goal-record.ts";
import { checkpointTriggerPrompt } from "../prompts/goal-prompts.ts";

/** Normalize checkpoints independently: deleting old markers shifts the cached prefix. */
export function compactGoalCheckpointContext(
 messages: readonly unknown[],
 _currentGoal: GoalRecord | null,
): unknown[] | null {
 let output: unknown[] | null = null;
 for (let i = 0; i < messages.length; i++) {
  const message = messages[i] as { customType?: string; details?: unknown; content?: unknown };
  const id = goalEventMessageId(message);
  if (id === null) { output?.push(message); continue; }
  output ??= messages.slice(0, i);
  output.push({ ...message, content: checkpointTriggerPrompt(id), display: false,
   details: { version: 2, kind: "checkpoint", goalId: id } });
 }
 return output;
}
