import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import { BRIDGE, declaredNames, threadNotes } from './fork.ts';
import { parseArgs } from './helpers.ts';
import { SideChat } from './side-chat.ts';

export { MAX_ROUNDS, parseArgs, usageLine } from './helpers.ts';

export default function btw(pi: ExtensionAPI): void {
  const side = new SideChat(pi);

  pi.registerTool({
    name: BRIDGE,
    label: 'btw',
    description: 'Internal executor for /btw side questions.',
    exposure: 'model-only',
    parameters: Type.Object({}),
    prepareLoadout(loadout) {
      side.loadout = loadout;
      return { hiddenDeclarations: [BRIDGE] };
    },
    execute: (_id, token, signal, _onUpdate, ctx) => side.delegate(token, signal, ctx.executeTool.bind(ctx)),
  });

  pi.on('context_with_system', (event) => {
    side.observed = [...event.messages];
    side.gained = [];
    side.awaitingPayload = true;
  });
  pi.on('before_provider_request', (event) => {
    if (!side.awaitingPayload) return;
    side.declared = declaredNames(event.payload);
    side.awaitingPayload = false;
  });
  pi.on('message_end', (event) => {
    if (side.observed) side.gained.push(event.message);
  });
  pi.on('session_start', (_event, ctx) => side.reset(ctx));
  pi.on('session_tree', () => side.forget());
  pi.on('session_shutdown', () => side.run?.controller.abort());
  pi.on('tool_call', (event, ctx) => side.checkCall(event, ctx));
  pi.on('tool_result', (event, ctx) => side.noteResult(event, ctx));

  pi.registerCommand('btw', {
    description:
      'Ask a side question; use /btw:inject to share it with the main thread. -r: read-only. No question: toggle the panel.',
    handler: async (args, ctx) => {
      const { question, readonly } = parseArgs(args);
      if (!question) return side.show(ctx, !side.visible);
      if (side.run) return ctx.ui.notify('/btw is still answering. Use /btw:stop first.', 'warning');
      void side.ask(question, readonly, ctx);
    },
  });
  pi.registerCommand('btw:stop', {
    description: 'Stop the running /btw answer. The main agent keeps going.',
    handler: async () => side.run?.controller.abort(),
  });
  pi.registerCommand('btw:clear', {
    description: 'Forget the /btw thread and hide its panel.',
    handler: async (_args, ctx) => side.clear(ctx),
  });
  pi.registerCommand('btw:inject', {
    description: 'Send the /btw questions and answers to the main agent.',
    handler: async (_args, ctx) => {
      const notes = threadNotes(side.thread);
      if (!notes) return ctx.ui.notify('The /btw thread is empty.', 'warning');
      pi.sendUserMessage(
        `Notes from my /btw side conversation:\n\n${notes}`,
        ctx.isIdle() ? undefined : { deliverAs: 'followUp' },
      );
    },
  });
}
