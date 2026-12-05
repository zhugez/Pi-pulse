import assert from 'node:assert/strict';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import registerTraceveil from '../../extensions/traceveil/index.ts';

export type Execute = NonNullable<Parameters<typeof registerTraceveil>[1]>;

export function harness(execute?: Execute) {
  const commands = new Map<string, Parameters<ExtensionAPI['registerCommand']>[1]>();
  const calls: Parameters<Execute>[] = [];
  const reports: string[][] = [];
  const notices: string[][] = [];
  const progressTitles: string[] = [];
  const state = {
    file: '/project with spaces/session;literal.jsonl' as string | undefined,
    leaf: 'selected-tip' as string | null,
    reads: 0,
  };
  const controller = new AbortController();
  const events = new Map<string, () => void>();
  let cancelProgress: (() => void) | undefined;
  const ctx: Pick<ExtensionCommandContext, 'cwd' | 'hasUI' | 'signal'> & {
    sessionManager: Pick<ExtensionCommandContext['sessionManager'], 'getSessionFile' | 'getLeafId'>;
    ui: Pick<ExtensionCommandContext['ui'], 'select' | 'notify' | 'editor'>;
  } = {
    cwd: '/project with spaces',
    hasUI: true,
    signal: controller.signal as AbortSignal | undefined,
    sessionManager: {
      getSessionFile: () => {
        state.reads++;
        return state.file;
      },
      getLeafId: () => {
        state.reads++;
        return state.leaf;
      },
    },
    ui: {
      select: (title, _options, options) => {
        progressTitles.push(title);
        assert.ok(options?.signal);
        const signal = options.signal;
        return new Promise<undefined>((resolve) => {
          cancelProgress = () => resolve(undefined);
          signal.addEventListener('abort', cancelProgress, { once: true });
          if (signal.aborted) cancelProgress();
        });
      },
      notify: (message, level = 'info') => {
        notices.push([message, level]);
      },
      editor: async (title, text = '') => {
        reports.push([title, text]);
        return undefined;
      },
    },
  };
  const api: Pick<ExtensionAPI, 'on' | 'registerCommand'> = {
    on: (event: string, listener: (...args: never[]) => unknown) => {
      events.set(event, listener);
      return () => {
        events.delete(event);
      };
    },
    registerCommand: (name, command) => {
      commands.set(name, command);
    },
  };
  registerTraceveil(api as ExtensionAPI, async (...args) => {
    calls.push(args);
    return execute ? execute(...args) : { stdout: '\u001b[31mreport\u001b[0m\n', stderr: '' };
  });
  const command = commands.get('traceveil');
  assert.ok(command);
  return {
    state,
    ctx,
    controller,
    events,
    cancel: () => {
      assert.ok(cancelProgress, 'A progress dialog must expose idle cancellation');
      cancelProgress();
    },
    calls,
    reports,
    notices,
    progressTitles,
    run: (args = '') => command.handler(args, ctx as ExtensionCommandContext),
  };
}
