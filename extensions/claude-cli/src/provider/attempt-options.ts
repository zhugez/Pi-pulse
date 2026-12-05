import {
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { TaskTrackerState } from "../types.js";

/** Extended stream options: pi's SimpleStreamOptions plus host plumbing. */
export type StreamViaCLiOptions = SimpleStreamOptions & {
  cwd?: string;
  /** Pre-built `--mcp-config` file used verbatim (tests, legacy hosts). */
  mcpConfigPath?: string;
  /**
   * The staged custom-tool schema and the handoff socket. The provider writes
   * one config file per CLI session from these so the schema server can route
   * proxied tool calls back to that session.
   */
  mcpConfig?: {
    schemaPath: string;
    /** Bumped whenever the schema file is rewritten. */
    version: number;
    /** Handoff socket path, or a promise of one (the broker starts lazily). */
    handoffSocket?: string | Promise<string | undefined>;
  };
  /** Called with account rate-limit state as the CLI reports it. */
  onRateLimit?: (info: Record<string, unknown>) => void;
  /**
   * Called with live sub-agent state as the CLI reports it. Ephemeral: this is
   * progress, not transcript, and must never be folded into turn content. The
   * durable half (start/finish) rides in the turn as markers instead.
   */
  onTaskProgress?: (state: TaskTrackerState) => void;
};
export type CliAttemptContext = {
  stream: AssistantMessageEventStream;
  model: Model<any>;
  context: { messages: any[]; systemPrompt?: string; tools?: any[] };
  options?: StreamViaCLiOptions;
  piOwned: boolean;
  failPiRequest: (error: string, reason?: "error" | "aborted") => void;
};
