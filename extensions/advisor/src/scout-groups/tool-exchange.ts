import type { AdvisorToolPolicies } from "../config/types.ts";
import {
  byteLength,
  contentParts,
  isRecord,
  isString,
} from "../content-utils.ts";
import type { RecordValue } from "../content-utils.ts";
import { conversationEntry } from "../conversation.ts";
import { toolCallId, toolCalls } from "../scout-protocol.ts";
import type { ScoutContextGroup } from "../scout-types.ts";
import { createGroup } from "./group.ts";
import type { DisclosureCaps } from "./group.ts";

const pendingAdvisorArguments = (part: RecordValue): RecordValue => {
  const value = isRecord(part.arguments) ? part.arguments : {};
  const allowed: RecordValue = {};

  for (const key of ["gitContext", "question"]) {
    if (key in value) {
      allowed[key] = value[key];
    }
  }

  return allowed;
};

const pendingInvocationDisclosure = (
  entry: RecordValue,
  invocationId: string,
  toolResultMaxLines: number,
  toolResultMaxBytes: number,
  policies: AdvisorToolPolicies,
  redact: boolean,
  imageNonce: string,
  disclosed: string
) => {
  if (!isRecord(entry.message)) {
    return disclosed;
  }

  const message: RecordValue = entry.message;

  const content = contentParts(message.content).map((part) => {
    if (
      !isRecord(part) ||
      part.type !== "toolCall" ||
      toolCallId(part) !== invocationId ||
      part.name !== "ask_advisor"
    ) {
      return part;
    }

    return { ...part, arguments: pendingAdvisorArguments(part) };
  });

  return conversationEntry(
    { ...entry, message: { ...message, content } },
    toolResultMaxLines,
    toolResultMaxBytes,
    policies,
    redact,
    true,
    imageNonce
  );
};

type ToolExchangeOutcome =
  | { kind: "group"; group: ScoutContextGroup }
  | { kind: "omitted"; bytes: number }
  | { kind: "invalid"; message: string };

const adjacentResultMismatch = (
  immediate: RecordValue | undefined,
  index: number,
  callIds: string[],
  callOwners: Map<string, { index: number; name: string }>
): string | undefined => {
  if (
    immediate?.type === "message" &&
    isRecord(immediate.message) &&
    immediate.message.role === "toolResult" &&
    isString(immediate.message.toolCallId) &&
    !callIds.includes(immediate.message.toolCallId) &&
    !callOwners.has(immediate.message.toolCallId)
  ) {
    return `Tool result at context entry ${index + 1} does not match its adjacent assistant group.`;
  }

  return undefined;
};

const collectResults = (
  calls: RecordValue[],
  callIds: string[],
  index: number,
  resultsByCall: Map<string, { entry: RecordValue; index: number }[]>,
  consumedResultIndexes: Set<number>,
  caps: DisclosureCaps,
  missing: Set<string>,
  resultParts: string[],
  resultEntryIds: string[]
): string | undefined => {
  for (const [callIndex, callId] of callIds.entries()) {
    const resultMatch = resultsByCall.get(callId)?.[0];

    if (!resultMatch) {
      missing.add(callId);
      continue;
    }

    if (resultMatch.index <= index) {
      return `Tool result at context entry ${resultMatch.index} precedes its assistant call.`;
    }

    const resultMessage = resultMatch.entry.message;
    const call = calls[callIndex];
    const expectedName = isString(call.name) ? call.name : "unknown";

    if (!isRecord(resultMessage) || resultMessage.toolName !== expectedName) {
      return `Tool result at context entry ${resultMatch.index} conflicts with call ${callId}.`;
    }

    consumedResultIndexes.add(resultMatch.index);

    const resultText = conversationEntry(
      resultMatch.entry,
      caps.toolResultMaxLines,
      caps.toolResultMaxBytes,
      caps.policies,
      caps.redact,
      true,
      caps.imageNonce
    );

    if (resultText) {
      resultParts.push(resultText);
    }

    resultEntryIds.push(
      isString(resultMatch.entry.id)
        ? resultMatch.entry.id
        : String(resultMatch.index)
    );
  }

  return undefined;
};

const missingOutcome = (
  entry: RecordValue,
  index: number,
  entryId: string,
  disclosed: string,
  callIds: string[],
  missing: Set<string>,
  resultParts: string[],
  resultEntryIds: string[],
  caps: DisclosureCaps
): ToolExchangeOutcome => {
  const { currentInvocationId } = caps;

  const pendingCurrentInvocation =
    currentInvocationId !== undefined &&
    missing.size === 1 &&
    missing.has(currentInvocationId) &&
    callIds.includes(currentInvocationId);

  if (!pendingCurrentInvocation) {
    return {
      bytes: byteLength([disclosed, ...resultParts].join("\n\n")),
      kind: "omitted",
    };
  }

  const pendingDisclosed = pendingInvocationDisclosure(
    entry,
    currentInvocationId,
    caps.toolResultMaxLines,
    caps.toolResultMaxBytes,
    caps.policies,
    caps.redact,
    caps.imageNonce,
    disclosed
  );

  return {
    group: createGroup(
      index,
      [entryId, ...resultEntryIds],
      "pending-invocation",
      [pendingDisclosed ?? disclosed, ...resultParts].join("\n\n"),
      true
    ),
    kind: "group",
  };
};

/** Groups an assistant message with its tool calls and matched results into
 * one indivisible tool-exchange (or pending-invocation) group. */
export const toolExchangeGroup = (
  entry: RecordValue,
  message: RecordValue,
  index: number,
  entryId: string,
  disclosed: string,
  immediate: RecordValue | undefined,
  indexed: {
    callOwners: Map<string, { index: number; name: string }>;
    resultsByCall: Map<string, { entry: RecordValue; index: number }[]>;
  },
  consumedResultIndexes: Set<number>,
  caps: DisclosureCaps
): ToolExchangeOutcome => {
  const calls = toolCalls(message);
  const callIds = calls.map(toolCallId).filter(isString);

  const adjacentFailure = adjacentResultMismatch(
    immediate,
    index,
    callIds,
    indexed.callOwners
  );

  if (adjacentFailure) {
    return { kind: "invalid", message: adjacentFailure };
  }

  const missing = new Set<string>();
  const resultParts: string[] = [];
  const resultEntryIds: string[] = [];

  const matchFailure = collectResults(
    calls,
    callIds,
    index,
    indexed.resultsByCall,
    consumedResultIndexes,
    caps,
    missing,
    resultParts,
    resultEntryIds
  );

  if (matchFailure) {
    return { kind: "invalid", message: matchFailure };
  }

  if (missing.size > 0) {
    return missingOutcome(
      entry,
      index,
      entryId,
      disclosed,
      callIds,
      missing,
      resultParts,
      resultEntryIds,
      caps
    );
  }

  return {
    group: createGroup(
      index,
      [entryId, ...resultEntryIds],
      "tool-exchange",
      [disclosed, ...resultParts].join("\n\n"),
      false
    ),
    kind: "group",
  };
};
