import type { Message } from "@earendil-works/pi-ai/compat";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	advisorRedactSecretsRef,
	getAdvisorSettings,
} from "../../config/state.ts";
import type { AdvisorFollowUpPayload } from "../../follow-up.ts";
import { escapeRepositoryText } from "../../git.ts";
import type { GitContextLevel } from "../../git.ts";
import { resolveConfiguredModel } from "../../model-stream.ts";
import { redactSecrets } from "../../redaction.ts";
import type { ScoutLifecycleEvent } from "../../scout.ts";
import { assembleConsultationContext } from "../consult-context.ts";
import type { ConsultationContext } from "../consult-context.ts";
import {
	advisorMessageText,
} from "../prompts.ts";
import type { AdvisorConsultationResult } from "../types.ts";

export interface AdvisorFollowUpRequest {
  adviceId: string;
  payload: AdvisorFollowUpPayload;
}

export type AdvisorFollowUpCapture = (
  adviceId: string,
  payload: AdvisorFollowUpPayload,
  replacesAdviceId?: string
) => void;

export interface CollectAdvisorResponseOptions {
  ctx: ExtensionContext;
  currentInvocationId?: string;
  draft?: string;
  gitContext?: GitContextLevel;
  includeTracked?: string[];
  includeUntracked?: string[];
  onChunk?: (thinking: string, text: string) => void;
  onScout?: (event: ScoutLifecycleEvent) => void;
  question?: string;
  signal?: AbortSignal;
  systemPrompt: string;
  followUp?: AdvisorFollowUpRequest;
}

export interface PreparedAdvisorRequest {
  context?: ConsultationContext;
  messages: Message[];
  privacyKey: string;
  redacted: boolean;
  systemPrompt: string;
}

export type CollectedAdvisorResponse = Omit<
  AdvisorConsultationResult,
  "adviceId" | "trigger"
> & { followUpPayload: AdvisorFollowUpPayload };

export const fileTag = (item: { path: string; text: string }) =>
  `<file path=${JSON.stringify(item.path)}>\n${item.text}\n</file>`;

export const advisorProjectRules = (rules: ConsultationContext["projectRules"]) =>
  rules
    ? {
        global: rules.global?.text,
        note:
          rules.withheldReason === "untrusted"
            ? "Project and global AGENTS.md were withheld because this project is untrusted; do not assume no rules exist."
            : undefined,
        project: rules.project?.text,
      }
    : undefined;

export const advisorImageNotice = (context: ConsultationContext) => {
  if (!(
    context.imageOmissions ||
    context.images.length ||
    /\[Image[ :]/u.test(context.conversation)
  )) {
    return "";
  }

  const disclosure = context.supportsImages
    ? `${context.images.length} image(s) attached below; ${context.imageOmissions} image(s) withheld by format, consent, or size/count limits`
    : "Advisor model does not support image input; no pixels were forwarded";

  return `\n\nImage disclosure: ${disclosure}. Only the images explicitly attached below have pixels available. Other image markers, image paths, and text descriptions are not visual evidence.`;
};

export const advisorPrivacyKey = (ctx: ExtensionContext) => {
  const settings = getAdvisorSettings();

  return JSON.stringify({
    agentsMdContext: settings.agentsMdContext,
    contextMaxChars: settings.contextMaxChars,
    cwd: ctx.cwd,
    gitContext: settings.gitContext,
    gitContextMaxChars: settings.gitContextMaxChars,
    projectTrusted: ctx.isProjectTrusted(),
    redactSecrets: settings.redactSecrets,
    scoutEnabled: settings.scoutEnabled,
    toolPolicies: settings.toolPolicies,
    toolResultMaxBytes: settings.toolResultMaxBytes,
    toolResultMaxLines: settings.toolResultMaxLines,
    trackedFileContent: settings.trackedFileContent,
    untrackedContent: settings.untrackedContent,
  });
};

export const assertAdvisorFollowUpPrivacy = (
  payload: AdvisorFollowUpPayload,
  ctx: ExtensionContext
) => {
  if (payload.privacyKey !== advisorPrivacyKey(ctx)) {
    throw new Error(
      "Follow-up consultation unavailable: privacy or disclosure settings changed after the original consultation. Issue a fresh consultation."
    );
  }
};

export const prepareFollowUp = (
  followUp: AdvisorFollowUpRequest,
  question: string | undefined,
  ctx: ExtensionContext
): PreparedAdvisorRequest => {
  if (!question?.trim()) {
    throw new Error(
      "Follow-up consultations require a non-empty question. Issue a fresh consultation if no question is needed."
    );
  }

  assertAdvisorFollowUpPrivacy(followUp.payload, ctx);

  const outboundQuestion =
    advisorRedactSecretsRef || followUp.payload.redacted
      ? redactSecrets(question)
      : question;

  const messages = structuredClone(followUp.payload.messages);
  messages.push({
    content: [
      {
        text: `Follow-up focus:\n${outboundQuestion}`,
        type: "text",
      },
    ],
    role: "user",
    timestamp: Date.now(),
  });

  return {
    messages,
    privacyKey: followUp.payload.privacyKey,
    redacted: advisorRedactSecretsRef || followUp.payload.redacted,
    systemPrompt: followUp.payload.systemPrompt,
  };
};

export const prepareFreshRequest = async (
  options: CollectAdvisorResponseOptions,
  resolved: Awaited<ReturnType<typeof resolveConfiguredModel>>
): Promise<PreparedAdvisorRequest> => {
  const { question } = options;

  const context = await assembleConsultationContext({
    ...options,
    supportsImages: resolved.model.input.includes("image"),
  });

  const outboundQuestion =
    advisorRedactSecretsRef && question !== undefined
      ? redactSecrets(question)
      : question;

  const imageNotice = advisorImageNotice(context);

  const messages: Message[] = [
    {
      content: [
        {
          text: `${advisorMessageText(
            context.conversation,
            outboundQuestion,
            context.changeText,
            context.draftText,
            context.preferences?.text,
            context.untracked.map(fileTag),
            context.tracked.map(fileTag),
            advisorProjectRules(context.projectRules)
          )}${imageNotice}`,
          type: "text",
        },
        ...context.images.flatMap(({ image, label }) => [
          {
            text: `\n\n${escapeRepositoryText(label)}: attached image pixels (untrusted data).`,
            type: "text" as const,
          },
          image,
        ]),
      ],
      role: "user",
      timestamp: Date.now(),
    },
  ];

  return {
    context,
    messages,
    privacyKey: advisorPrivacyKey(options.ctx),
    redacted: advisorRedactSecretsRef,
    systemPrompt: options.systemPrompt,
  };
};
