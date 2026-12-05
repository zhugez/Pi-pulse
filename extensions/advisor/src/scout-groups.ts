import { byteLength, isRecord, isString } from "./content-utils.ts";
import type { RecordValue } from "./content-utils.ts";
import { conversationEntry } from "./conversation.ts";
import { createGroup } from "./scout-groups/group.ts";
import type { DisclosureCaps } from "./scout-groups/group.ts";
import { toolExchangeGroup } from "./scout-groups/tool-exchange.ts";
import { invalid } from "./scout-protocol.ts";
import type {
  InvalidProtocolResult,
  ScoutContextGroup,
} from "./scout-types.ts";

export { groupWire, groupWireBytes } from "./scout-groups/group.ts";
export type { DisclosureCaps } from "./scout-groups/group.ts";

export interface GroupPass {
  groups: ScoutContextGroup[];
  ok: true;
  protocolOmittedBytes: number;
  protocolOmittedCount: number;
}

const ownerOf = (
  message: RecordValue,
  callOwners: Map<string, { index: number; name: string }>
) =>
  isString(message.toolCallId) ? callOwners.get(message.toolCallId) : undefined;

const contentPartsOf = (message: RecordValue) =>
  Array.isArray(message.content) ? message.content : [];

const hasCalls = (message: RecordValue) =>
  contentPartsOf(message).some(
    (part) => isRecord(part) && part.type === "toolCall"
  );

type EntryOutcome =
  | { kind: "group"; group: ScoutContextGroup }
  | { kind: "omitted"; bytes: number }
  | { kind: "invalid"; message: string }
  | { kind: "skipped" };

const toolResultOutcome = (
  message: RecordValue,
  index: number,
  disclosed: string,
  callOwners: Map<string, { index: number; name: string }>,
  consumedResultIndexes: Set<number>
): EntryOutcome => {
  if (consumedResultIndexes.has(index)) {
    return { kind: "skipped" };
  }

  if (ownerOf(message, callOwners)) {
    return {
      kind: "invalid",
      message: `Tool result at context entry ${index} precedes or conflicts with its retained call.`,
    };
  }

  // Retained results without their call are unavailable optional evidence
  // and are never offered to Scout.
  return { bytes: byteLength(disclosed), kind: "omitted" };
};

const groupForEntry = (
  entry: RecordValue,
  index: number,
  disclosed: string,
  immediate: RecordValue | undefined,
  indexed: {
    callOwners: Map<string, { index: number; name: string }>;
    latestUserIndex: number;
    resultsByCall: Map<string, { entry: RecordValue; index: number }[]>;
  },
  consumedResultIndexes: Set<number>,
  caps: DisclosureCaps
): EntryOutcome => {
  const entryId = isString(entry.id) ? entry.id : String(index);

  if (entry.type !== "message" || !isRecord(entry.message)) {
    return {
      group: createGroup(index, [entryId], "compaction", disclosed, false),
      kind: "group",
    };
  }

  const { message } = entry;

  if (message.role === "user") {
    return {
      group: createGroup(
        index,
        [entryId],
        "user",
        disclosed,
        index === indexed.latestUserIndex
      ),
      kind: "group",
    };
  }

  if (message.role === "toolResult") {
    return toolResultOutcome(
      message,
      index,
      disclosed,
      indexed.callOwners,
      consumedResultIndexes
    );
  }

  if (message.role !== "assistant") {
    return { kind: "skipped" };
  }

  if (!hasCalls(message)) {
    return {
      group: createGroup(index, [entryId], "assistant", disclosed, false),
      kind: "group",
    };
  }

  return toolExchangeGroup(
    entry,
    message,
    index,
    entryId,
    disclosed,
    immediate,
    indexed,
    consumedResultIndexes,
    caps
  );
};

/** Second entry pass: groups each disclosed entry, delegating
 * assistant-with-calls entries to the tool-exchange builder. */
export const buildGroups = (
  entries: unknown[],
  indexed: {
    callOwners: Map<string, { index: number; name: string }>;
    latestUserIndex: number;
    resultsByCall: Map<string, { entry: RecordValue; index: number }[]>;
  },
  caps: DisclosureCaps & {
    maxGroupBytes: number;
  }
): GroupPass | InvalidProtocolResult => {
  const groups: ScoutContextGroup[] = [];
  const consumedResultIndexes = new Set<number>();
  let protocolOmittedBytes = 0;
  let protocolOmittedCount = 0;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];

    if (!isRecord(entry)) {
      continue;
    }

    const disclosed = conversationEntry(
      entry,
      caps.toolResultMaxLines,
      caps.toolResultMaxBytes,
      caps.policies,
      caps.redact,
      true,
      caps.imageNonce
    );

    if (!disclosed) {
      continue;
    }

    const next = entries[index + 1];
    const immediate = isRecord(next) ? next : undefined;

    const outcome = groupForEntry(
      entry,
      index,
      disclosed,
      immediate,
      indexed,
      consumedResultIndexes,
      caps
    );

    if (outcome.kind === "invalid") {
      return invalid(outcome.message);
    }

    if (outcome.kind === "omitted") {
      protocolOmittedCount += 1;
      protocolOmittedBytes += outcome.bytes;
    } else if (outcome.kind === "group") {
      groups.push(outcome.group);
    }
  }

  return {
    groups,
    ok: true,
    protocolOmittedBytes,
    protocolOmittedCount,
  };
};

/** Final pass: selects groups within the transport and conversation budgets,
 * keeping every required group. */
