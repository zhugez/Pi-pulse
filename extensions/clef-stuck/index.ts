/**
 * clef-stuck: when the agent fails several tool calls in a row, ask Clef Flash (a decision model on
 * Workers AI) whether it is stuck, and if so tell the model and the user to change approach.
 *
 * Advisory only: the tool result gets a banner, nothing is blocked. The classifier runs only after
 * CLEF_STUCK_AFTER consecutive failures, so healthy sessions never call it.
 *
 * Needs CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID for the cloudflare-workers-ai provider
 * (or a login that exposes the model). Off with CLEF_STUCK=0.
 * Env: CLEF_STUCK_AFTER (default 3), CLEF_STUCK_THRESHOLD (default 0.8).
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const ENABLED = process.env.CLEF_STUCK !== '0';
const AFTER = Number(process.env.CLEF_STUCK_AFTER ?? 3);
const THRESHOLD = Number(process.env.CLEF_STUCK_THRESHOLD ?? 0.8);
const KEEP = 6;

type Attempt = { tool: string; input: string; output: string };

export default function (pi: ExtensionAPI) {
  if (!ENABLED) return;
  const recent: Attempt[] = [];
  let failures = 0;
  let busy = false;

  pi.on('tool_result', async (event, ctx) => {
    if (!event.isError) {
      failures = 0;
      recent.length = 0;
      return;
    }
    const output = event.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .slice(0, 300);
    recent.push({ tool: event.toolName, input: JSON.stringify(event.input).slice(0, 200), output });
    if (recent.length > KEEP) recent.shift();
    failures++;
    // Ask at AFTER, 2*AFTER, ...; skip while a previous ask is in flight.
    if (failures % AFTER !== 0 || busy) return;

    const clef = ctx.modelRegistry.findOfType('classifier', 'cloudflare-workers-ai', '@cf/cloudflare/clef-flash');
    if (!clef) return;
    busy = true;
    try {
      const result = await ctx.modelRegistry.classify(
        clef,
        {
          state: { consecutive_failures: failures, recent_failed_tool_calls: recent },
          questions: {
            stuck: {
              type: 'bool',
              instructions:
                'A coding agent made these consecutive failing tool calls. Is it repeating the same failing approach, so it should change strategy or ask the user?',
              criteria: {
                true: 'Same or near-identical calls keep failing with the same error',
                false: 'Failures differ and the agent is making progress',
              },
            },
          },
        },
        { signal: ctx.signal },
      );
      const answer = result.stopReason === 'stop' ? result.answers.stuck : undefined;
      if (answer?.type !== 'bool' || answer.probability < THRESHOLD) return;

      const p = answer.probability.toFixed(2);
      ctx.ui.notify(`clef-stuck: agent looks stuck after ${failures} failures (P=${p})`, 'warning');
      return {
        content: [
          {
            type: 'text' as const,
            text: `[clef-stuck] ${failures} consecutive tool failures, P(stuck) = ${p}. Stop repeating this approach: try a different one or ask the user.`,
          },
          ...event.content,
        ],
      };
    } catch {
      // advisory: a classifier failure must never break the tool result
    } finally {
      busy = false;
    }
  });
}
