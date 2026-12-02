// /home/dev/pi-pulse/extensions/ponytail/index.ts
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { type ExtensionAPI, type ExtensionCommandContext, stripFrontmatter } from '@earendil-works/pi-coding-agent';

// @ts-expect-error untyped js module from bundled runtime dependency
import ponytailExtension from '../../node_modules/@dietrichgebert/ponytail/pi-extension/index.js';
import { resolveCrapper, runCrapper } from '../crap/index.ts';

/** Rows of the CRAP table handed to the audit; the tail is noise for a prompt. */
export const SNAPSHOT_ROWS = 5;
export const SNAPSHOT_TIMEOUT_MS = 120_000;

/**
 * An over-engineering audit that guesses which functions are too complex is
 * just opinion. crapper measures it, so the audit starts from numbers.
 * Returns undefined when crapper is missing or scores nothing, leaving the
 * command exactly as it was. onStart runs only when crapper will run: the
 * caller blocks until crapper exits, so the user needs a sign of life.
 */
export async function buildGateSnapshot(
  cwd: string | undefined,
  args: string,
  onStart?: () => void,
): Promise<string | undefined> {
  if (!cwd) return undefined;
  const binary = resolveCrapper(cwd);
  if (!binary) return undefined;

  const scope = args.trim().split(/\s+/).filter(Boolean);
  onStart?.();
  const result = await runCrapper({
    binary,
    args: ['--no-coverage', ...scope],
    cwd,
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
  });
  if (result.status !== 'ok' || result.rows.length === 0) return undefined;

  const lines = result.rows
    .slice(0, SNAPSHOT_ROWS)
    .map((row) => `  CC=${row.complexity} ${row.name} (${row.namespace})`);
  if (result.rows.length > SNAPSHOT_ROWS) lines.push(`  … ${result.rows.length - SNAPSHOT_ROWS} more`);

  return [
    '## Gate snapshot (crapper, complexity only — not a path)',
    `${result.rows.length} functions, worst first. The CRAP gate is 10; a function at CC >= 10 fails it at any coverage.`,
    ...lines,
  ].join('\n');
}

/**
 * /razor is one message, not two. Pi expands only the leading /skill: of a
 * message, and a second send can start before the first run is marked active.
 * So be-delusional goes into the audit's arguments as a skill block.
 * Returns undefined when the be-delusional skill is not loaded.
 *
 * text is a path to audit, or a task when isTask is set. A task has no path,
 * so the agent finds the code that the task is about and audits only that.
 * The command cannot run crapper before the agent finds that code, so the
 * agent runs crapper (the binary given here) on what it finds.
 */
export function buildRazorBrief(
  pi: Pick<ExtensionAPI, 'getCommands'>,
  text: string,
  isTask = false,
  crapper?: string,
): string | undefined {
  const skill = pi.getCommands().find((command) => command.name === 'skill:be-delusional');
  if (!skill) return undefined;
  const { path, baseDir } = skill.sourceInfo;
  const body = stripFrontmatter(readFileSync(path, 'utf8')).trim();

  const steps = isTask
    ? [
        `The user's task: ${text}`,
        'That task is not a path.',
        'If the task names no code, file, project or product, do not search and do not audit.',
        'Otherwise, find the code that the task is about.',
        ...(crapper
          ? [
              `Then run \`${crapper} --no-coverage <path of that code>\` with a ${SNAPSHOT_TIMEOUT_MS / 1000} s timeout.`,
              'Treat the five functions with the highest CC as the gate snapshot. The CRAP gate is 10.',
            ]
          : []),
        'Audit only that code.',
        'If you cannot find that code, say so and do not audit.',
        'Do not stop after the audit.',
        'Next, follow the be-delusional skill below.',
        "The task for that skill is the user's task above.",
        'Use the audit findings as evidence for that skill, when there are findings.',
      ]
    : [
        'Do not stop after the audit report.',
        'Next, follow the be-delusional skill below.',
        `The task for that skill: cut what the audit found in ${text || 'this repo'}.`,
        'Use radical subtraction as the lever.',
        'Take the baseline from the `net:` line of the audit and from the gate snapshot, when one is above.',
        'If the audit ends with `Lean already. Ship.`, stop there and do not follow the skill.',
      ];

  return [
    '## Razor (instructions, not a path)',
    ...steps,
    '',
    `<skill name="be-delusional" location="${path}">`,
    ...(baseDir ? [`References are relative to ${baseDir}.`, ''] : []),
    body,
    '</skill>',
  ].join('\n');
}

export default function registerPonytail(pi: ExtensionAPI): void {
  ponytailExtension(pi);

  const snapshot = (args: string, ctx: ExtensionCommandContext): Promise<string | undefined> =>
    buildGateSnapshot(ctx.cwd, args, () =>
      ctx.ui.notify(
        `crapper is measuring complexity. A large tree can take up to ${SNAPSHOT_TIMEOUT_MS / 1000} s.`,
        'info',
      ),
    );

  const send = (ctx: ExtensionCommandContext, ...parts: Array<string | undefined>): void => {
    const message = ['/skill:ponytail-audit', parts.filter(Boolean).join('\n\n')].filter(Boolean).join(' ');

    if (ctx.isIdle()) {
      pi.sendUserMessage(message, { expandPromptTemplates: true });
      return;
    }
    pi.sendUserMessage(message, { deliverAs: 'followUp', expandPromptTemplates: true });
    ctx.ui.notify('/skill:ponytail-audit queued as follow-up.', 'info');
  };

  pi.registerCommand('pnt-opt', {
    description: 'Run /skill:ponytail-audit (whole-repo over-engineering audit) with a crapper complexity snapshot',
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> =>
      send(ctx, args.trim(), await snapshot(args, ctx)),
  });

  pi.registerCommand('razor', {
    description: 'Audit a path or the code behind a task, then write a be-delusional prompt from the findings',
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const text = args.trim();
      // A token that is not a path makes the text a task. crapper must not get a task:
      // it scans the whole working directory for a fragment that matches nothing.
      const isTask = text.split(/\s+/).some((token) => token && !existsSync(resolve(ctx.cwd, token)));
      const brief = buildRazorBrief(pi, text, isTask, isTask ? resolveCrapper(ctx.cwd) : undefined);
      if (!brief) {
        ctx.ui.notify('/razor needs the be-delusional skill, and that skill is not loaded.', 'error');
        return;
      }
      if (isTask) send(ctx, brief);
      else send(ctx, text, await snapshot(args, ctx), brief);
    },
  });
}
