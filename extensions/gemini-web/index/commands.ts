import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { PROVIDER_ID, safeWebError, type WebModel } from '../protocol.js';
import { CookieCredentialStore, parseAnyCookieInput, readCookieImport } from '../auth.js';
import type { GeminiWebClient } from '../client.js';

export type GeminiWebCommandDeps = Readonly<{
  store: CookieCredentialStore;
  getClient: () => GeminiWebClient;
  resetClient: () => GeminiWebClient;
  closeClient: () => void;
  registerCurrentProvider: (models: readonly WebModel[], hasAuth: boolean) => void;
  runCommand: (ctx: ExtensionCommandContext, fn: (signal: AbortSignal) => Promise<void>) => Promise<void>;
}>;

function emitCommandOutput(
  ctx: ExtensionCommandContext,
  text: string,
  type: 'info' | 'warning' | 'error' = 'info',
): void {
  if (ctx.hasUI) {
    ctx.ui.notify(text, type);
    return;
  }
  if (type === 'warning' || type === 'error') {
    console.error(text);
  } else {
    console.log(text);
  }
}

export function registerGeminiWebCommands(pi: ExtensionAPI, deps: GeminiWebCommandDeps): void {
  const { store, getClient, resetClient, closeClient, registerCurrentProvider, runCommand } = deps;

  pi.registerCommand('gemini-web.login', {
    description: 'Quick login for Gemini Web: paste cURL, Cookie-Editor JSON, or raw cookie header',
    handler: async (args, ctx) => {
      let rawText = args.trim();
      if (!rawText) {
        if (ctx.hasUI) {
          const input = await ctx.ui.input(
            'Paste Gemini Web cURL, Cookie-Editor JSON, or Cookie header:',
            'Right-click gemini.google.com in DevTools -> Copy as cURL, or export from Cookie-Editor',
          );
          if (!input || !input.trim()) {
            emitCommandOutput(ctx, 'Gemini Web login cancelled.', 'info');
            return;
          }
          rawText = input.trim();
        } else {
          emitCommandOutput(
            ctx,
            'Usage: /gemini-web.login <paste-curl-or-json-or-cookie-string>',
            'error',
          );
          return;
        }
      }

      await (ctx as { waitUntilIdle?: () => Promise<void> }).waitUntilIdle?.();

      await runCommand(ctx, async (signal) => {
        try {
          const cred = parseAnyCookieInput(rawText);
          closeClient();
          await store.update(async () => cred, signal);
          const c = resetClient();

          try {
            const models = await c.refresh({ signal });
            registerCurrentProvider(models, true);
            emitCommandOutput(
              ctx,
              `Successfully logged into Gemini Web (account slot ${cred.authUser}, ${models.length} model(s) discovered)! Provider is ready in /model.`,
            );
          } catch (refreshErr) {
            registerCurrentProvider([], true);
            emitCommandOutput(
              ctx,
              `Credentials saved for slot ${cred.authUser}, but model discovery failed: ${safeWebError(refreshErr)}. Run /gemini-web.refresh to retry.`,
              'warning',
            );
          }
        } catch (err) {
          emitCommandOutput(
            ctx,
            `Failed to parse Gemini Web credentials: ${safeWebError(err)}. Ensure it includes __Secure-1PSID and __Secure-1PSIDTS.`,
            'error',
          );
        }
      });
    },
  });

  pi.registerCommand('gemini-web.import', {
    description: 'Import full Google cookie header from a private 0600 file',
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      if (
        trimmed.includes('__Secure-') ||
        (trimmed.includes(';') && !trimmed.includes('--auth-user'))
      ) {
        emitCommandOutput(
          ctx,
          'Usage: /gemini-web.import <private-file-path> --auth-user <N>. Do not pass cookies directly as command arguments (use /gemini-web.login instead).',
          'error',
        );
        return;
      }
      const slotMatch = trimmed.match(/(?:^|\s+)--auth-user(?:=|\s+)(\d+)(?:\s+|$)/);
      if (!slotMatch) {
        emitCommandOutput(
          ctx,
          'Usage: /gemini-web.import <private-file-path> --auth-user <N> (where N is Google account index, e.g. 0)',
          'error',
        );
        return;
      }
      const authUser = parseInt(slotMatch[1], 10);
      let rawPath = trimmed.replace(slotMatch[0], ' ').trim();
      if (
        (rawPath.startsWith('"') && rawPath.endsWith('"')) ||
        (rawPath.startsWith("'") && rawPath.endsWith("'"))
      ) {
        rawPath = rawPath.slice(1, -1);
      }
      if (!rawPath) {
        emitCommandOutput(
          ctx,
          'Usage: /gemini-web.import <private-file-path> --auth-user <N>',
          'error',
        );
        return;
      }

      await (ctx as { waitUntilIdle?: () => Promise<void> }).waitUntilIdle?.();

      await runCommand(ctx, async (signal) => {
        try {
          const cred = await readCookieImport(rawPath, authUser, signal);
          closeClient();
          await store.update(async () => cred, signal);
          const c = resetClient();

          try {
            const models = await c.refresh({ signal });
            registerCurrentProvider(models, true);
            emitCommandOutput(
              ctx,
              `Imported Gemini Web session (slot ${cred.authUser}, ${models.length} model(s) discovered). Provider is ready in /model.`,
            );
          } catch (refreshErr) {
            registerCurrentProvider([], true);
            emitCommandOutput(
              ctx,
              `Imported credentials saved for slot ${cred.authUser}, but initial verification failed: ${safeWebError(refreshErr)}. Run /gemini-web.refresh to retry.`,
              'warning',
            );
          }
        } catch (err) {
          emitCommandOutput(
            ctx,
            `Failed to import cookie credentials: ${safeWebError(err)}`,
            'error',
          );
        }
      });
    },
  });

  pi.registerCommand('gemini-web.refresh', {
    description: 'Refresh Gemini Web dynamic models and opportunistic cookie rotation',
    handler: async (args, ctx) => {
      if (args.trim().length > 0) {
        emitCommandOutput(ctx, 'Usage: /gemini-web.refresh takes no arguments.', 'error');
        return;
      }
      await (ctx as { waitUntilIdle?: () => Promise<void> }).waitUntilIdle?.();

      await runCommand(ctx, async (signal) => {
        try {
          const cred = await store.read(signal);
          if (!cred) {
            emitCommandOutput(
              ctx,
              'No Gemini Web credentials configured. Run /gemini-web.import first.',
              'warning',
            );
            return;
          }
          const c = getClient();
          const models = await c.refresh({ signal });
          registerCurrentProvider(models, true);
          emitCommandOutput(
            ctx,
            `Refreshed Gemini Web catalog (slot ${cred.authUser}): ${models.length} model(s) available.`,
          );
        } catch (err) {
          emitCommandOutput(
            ctx,
            `Failed to refresh Gemini Web models: ${safeWebError(err)}`,
            'error',
          );
        }
      });
    },
  });

  pi.registerCommand('gemini-web.logout', {
    description: 'Log out of Gemini Web and remove local credentials and cached models',
    handler: async (args, ctx) => {
      if (args.trim().length > 0) {
        emitCommandOutput(ctx, 'Usage: /gemini-web.logout takes no arguments.', 'error');
        return;
      }
      await (ctx as { waitUntilIdle?: () => Promise<void> }).waitUntilIdle?.();

      await runCommand(ctx, async (signal) => {
        try {
          closeClient();
          await store.update(async () => undefined, signal);
          registerCurrentProvider([], false);
          if (
            typeof (pi as { unregisterProvider?: (id: string) => void }).unregisterProvider ===
            'function'
          ) {
            try {
              (pi as { unregisterProvider?: (id: string) => void }).unregisterProvider!(
                PROVIDER_ID,
              );
            } catch {
              // ignore
            }
          }
          emitCommandOutput(
            ctx,
            'Logged out of Gemini Web. Stored credentials and cached models removed.',
          );
        } catch (err) {
          emitCommandOutput(
            ctx,
            `Failed to log out: ${safeWebError(err)}`,
            'error',
          );
        }
      });
    },
  });

  pi.registerCommand('gemini-web.status', {
    description: 'Show Gemini Web provider status, slot, and disclosures',
    handler: async (args, ctx) => {
      if (args.trim().length > 0) {
        emitCommandOutput(ctx, 'Usage: /gemini-web.status takes no arguments.', 'error');
        return;
      }
      await runCommand(ctx, async (signal) => {
        try {
          const cred = await store.read(signal);
          if (!cred) {
            emitCommandOutput(
              ctx,
              [
                'Gemini Web Provider Status:',
                '• Status: Not configured (run /gemini-web.import <path> --auth-user <N>)',
                '• Mode: Buffered Web responses (not real streaming)',
                '• Tool Calling: Prompt-based bridge with Pi validation (not native)',
                '• Reasoning: Adjustable via /thinking (low/medium/high, default low; unverified server compliance)',
                '• Usage/Cost: Unmeasured (reported 0 placeholders are unmeasured, not free)',
                '• Limits: Planning limits (context 32768, output 8192); real Web limits unknown',
              ].join('\n'),
            );
            return;
          }

          const ageMs = cred.catalogCheckedAt ? Date.now() - cred.catalogCheckedAt : undefined;
          const ageStr = ageMs !== undefined ? `${Math.round(ageMs / 60000)}m ago` : 'never';

          emitCommandOutput(
            ctx,
            [
              'Gemini Web Provider Status:',
              `• Status: Configured (Google auth-user slot: ${cred.authUser})`,
              `• Models: ${cred.models.length} model(s) discovered (checked ${ageStr})`,
              '• Mode: Buffered Web responses (not real streaming)',
              '• Tool Calling: Prompt-based bridge with Pi validation (not native)',
              '• Reasoning: Adjustable via /thinking (low/medium/high, default low; unverified server compliance)',
              '• Usage/Cost: Unmeasured (reported 0 placeholders are unmeasured, not free)',
              '• Limits: Planning limits (context 32768, output 8192); real Web limits unknown',
            ].join('\n'),
          );
        } catch (err) {
          emitCommandOutput(
            ctx,
            `Failed to get status: ${safeWebError(err)}`,
            'error',
          );
        }
      });
    },
  });
}
