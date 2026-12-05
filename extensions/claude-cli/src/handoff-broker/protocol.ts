/** One MCP `tools/call` waiting for pi's result. */
export interface HandoffCall {
  toolUseId: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Answer the CLI. Safe to call once; later calls are ignored. */
  respond(result: HandoffResult): void;
}

/** MCP tool result shape the schema server relays verbatim. */
export interface HandoffResult {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
}

export interface HandoffTarget {
  onHandoffCall(call: HandoffCall): void;
}

/** Text result helper for error answers. */
export function errorResult(message: string): HandoffResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

export const NO_TARGET_MESSAGE =
  "pi is not attached to this Claude session; the tool was not executed.";

export const UNAUTHORIZED_MESSAGE =
  "unauthorized handoff request: bad or missing secret";

/**
 * A request line this large is not a tool call, it is a peer filling our heap.
 * Real arguments are bounded by what fits in the model's context.
 */
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/**
 * A connected peer that sends no complete request in this long is dropped.
 *
 * It bounds the REQUEST, never the call: once a request line has arrived the
 * timer stops, because what follows is pi running the tool, and that takes as
 * long as the tool takes. Under pi context every tool comes through here,
 * `bash` included, and a build or test suite runs for minutes. Before this
 * was scoped, any tool slower than a minute lost its connection and the model
 * read "pi closed the connection without a result" while pi recorded the real
 * output, so the CLI's history and pi's disagreed about what the tool said.
 */
export const HANDOFF_REQUEST_TIMEOUT_MS = 60_000;

export interface IncomingCall {
  session: string;
  toolUseId: string;
  name: string;
  arguments: Record<string, unknown>;
  secret: unknown;
}

export function parseIncoming(line: string): IncomingCall | undefined {
  try {
    const msg = JSON.parse(line);
    if (!msg || msg.type !== "call") return undefined;
    if (typeof msg.session !== "string" || typeof msg.name !== "string")
      return undefined;
    const args =
      msg.arguments &&
      typeof msg.arguments === "object" &&
      !Array.isArray(msg.arguments)
        ? (msg.arguments as Record<string, unknown>)
        : {};
    return {
      session: msg.session,
      toolUseId: typeof msg.toolUseId === "string" ? msg.toolUseId : "",
      name: msg.name,
      arguments: args,
      secret: msg.secret,
    };
  } catch {
    return undefined;
  }
}
