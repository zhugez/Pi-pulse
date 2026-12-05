import { antigravityHeaders, endpointCandidates, jsonOrTextError, parseApiKey } from "../client/client.js";
import { AntigravityRequestType, AntigravityUserAgent, GeminiRole } from "../types/enums.js";
import { antigravityFetch } from "../utils/http.js";
import { safeError } from "../utils/security.js";
import { antigravityRequestEnvelope, isRecord } from "../utils/util.js";
import { candidateList, firstUnknownItem, formatSearchResult, parseSearchResponse } from "./response.js";

export { formatSearchResult, parseSearchResponse } from "./response.js";

/** Default search model: fast grounding model for interactive tool calls. */
export const DEFAULT_SEARCH_MODEL = "gemini-3.5-flash-lite";

/** Fallback runtime candidates if the primary model is missing or out of capacity. */
export const SEARCH_MODEL_FALLBACKS = [
  DEFAULT_SEARCH_MODEL,
  "gemini-3.1-flash-lite",
  "gemini-3-flash",
] as const;

export const SEARCH_SYSTEM_INSTRUCTION = `You are a careful research assistant using Google Search grounding.
Return a compact evidence brief with exactly these sections:
## Findings
## Gaps
## Next checks

Rules:
- Verify each claim inside the specific item, function, or section it refers to. Do not copy an attribute from a neighboring entry on the same page.
- Prefer primary documentation and exact names, versions, and constraints over marketing summaries.
- If a fact is not supported by a retrieved source, put it under Gaps instead of stating it as a finding.
- Keep the brief short enough for an interactive agent tool call.`;

export type SearchSource = {
  /** Original groundingChunks index, including gaps from skipped non-web chunks. */
  index?: number;
  title: string;
  url: string;
};

export type SearchSupport = {
  text: string;
  startIndex?: number;
  endIndex?: number;
  partIndex?: number;
  sourceIndices: number[];
};

export type SearchResult = {
  text: string;
  sources: SearchSource[];
  queries: string[];
  /** Optional so existing callers can still construct results with the original shape. */
  parts?: Array<{ index: number; text: string }>;
  supports?: SearchSupport[];
};

export type ExecuteSearchOptions = {
  apiKey?: string;
  query: string;
  instruction?: string;
  urls?: string[];
  thinking?: boolean;
  signal?: AbortSignal;
};

export type SearchCommandArgs = {
  query: string;
  urls?: string[];
  thinking?: boolean;
};

/**
 * Parse arguments for the interactive `/antigravity.search` command.
 * Supports flags:
 *   --thinking: enable deep reasoning for search planning
 *   --url <url>: pass target URL for context analysis (can be repeated)
 *
 * @param args - Raw string of CLI arguments.
 * @returns Parsed command arguments containing query, optional URLs, and thinking flag.
 */
export function parseSearchCommandArgs(args: string): SearchCommandArgs {
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const out: SearchCommandArgs = { query: "" };
  const rest: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    const next = tokens[i + 1];

    if (token === "--thinking") {
      out.thinking = true;
      continue;
    }
    if (token === "--url" && next) {
      out.urls = out.urls ?? [];
      out.urls.push(next);
      i += 1;
      continue;
    }
    rest.push(token);
  }

  out.query = rest.join(" ");
  return out;
}

/**
 * Builds the Antigravity wire request payload for Gemini Google Search Grounding.
 * Includes the required `requestType` and `requestId` envelope fields.
 *
 * @param options - Options including search query, lead agent directives, target URLs, and thinking preference.
 * @param model - Target model identifier (e.g., `gemini-3-flash`).
 * @param projectId - Google Cloud Project ID.
 * @returns Serialized request object matching the Antigravity wire contract.
 */
export function buildSearchRequest(
  options: {
    query: string;
    instruction?: string;
    urls?: string[];
    thinking?: boolean;
  },
  model: string,
  projectId: string,
): Record<string, unknown> {
  let systemInstructionText = SEARCH_SYSTEM_INSTRUCTION;
  if (options.instruction?.trim()) {
    systemInstructionText += `\n\n[SPECIFIC DIRECTIVE FROM LEAD AGENT]:\n${options.instruction.trim()}\nYou MUST strictly follow this directive during search query formulation and synthesis.`;
  }

  let prompt = options.query.trim();
  if (options.instruction?.trim()) {
    prompt = `[Lead Agent Directive]: ${options.instruction.trim()}\n\nSearch Query: ${prompt}`;
  }
  if (options.urls && options.urls.length > 0) {
    prompt += `\n\nURLs to analyze in detail:\n${options.urls.join("\n")}`;
  }

  const tools: Array<Record<string, unknown>> = [{ googleSearch: {} }];
  if (options.urls && options.urls.length > 0) {
    tools.push({ urlContext: {} });
  }

  // Default budget stays at 0 so interactive lookups stay fast. --thinking opts into planning.
  const thinkingBudget = options.thinking ? 4096 : 0;
  const envelope = antigravityRequestEnvelope(model, false);

  return {
    project: projectId,
    model,
    request: {
      systemInstruction: {
        role: GeminiRole.User,
        parts: [{ text: systemInstructionText }],
      },
      contents: [
        {
          role: GeminiRole.User,
          parts: [{ text: prompt }],
        },
      ],
      tools,
      generationConfig: {
        thinkingConfig: {
          thinkingBudget,
          includeThoughts: false,
        },
      },
    },
    requestType: AntigravityRequestType.Agent,
    userAgent: AntigravityUserAgent.Antigravity,
    requestId: envelope.requestId,
  };
}

/**
 * Execute real-time Google Search grounding via Antigravity backend with automatic fallback.
 *
 * @param options - Execution options containing query, API credentials, and optional directives.
 * @returns Markdown formatted search result with synthesis, citations, and search queries.
 */
export async function executeAntigravitySearch(options: ExecuteSearchOptions): Promise<string> {
  const query = options.query.trim();
  if (!query) throw new Error("Search query is required.");

  const creds = parseApiKey(options.apiKey);
  const headers = antigravityHeaders(creds.token);

  let lastError = "no endpoint available";

  for (const model of SEARCH_MODEL_FALLBACKS) {
    const body = JSON.stringify(buildSearchRequest(options, model, creds.projectId));

    for (const endpoint of endpointCandidates()) {
      if (options.signal?.aborted) throw new Error("Search request was aborted");

      try {
        const response = await antigravityFetch(`${endpoint}/v1internal:generateContent`, {
          method: "POST",
          headers,
          body,
          signal: options.signal,
        });

        if (!response.ok) {
          lastError = jsonOrTextError(await response.text()).slice(0, 400);
          if (response.status === 404 || [429, 500, 502, 503, 504].includes(response.status)) {
            continue; // Retry next endpoint for transient failures or missing model endpoints
          }
          // Fail fast on non-retryable client errors (e.g. 400 Bad Request, 401 Unauthorized, 403 Forbidden)
          throw Object.assign(new Error(lastError), { fatal: true });
        }

        const data: unknown = await response.json();
        const cand = firstUnknownItem(candidateList(data));

        const candidateText =
          isRecord(cand) && isRecord(cand.content) && Array.isArray(cand.content.parts)
            ? (cand.content.parts[0] as { text?: string })?.text
            : undefined;

        // Skip responses indicating deprecated model and move to next fallback model
        if (candidateText && candidateText.includes("is no longer available. Please switch")) {
          lastError = `Model ${model} deprecated: ${candidateText.slice(0, 100)}`;
          break;
        }

        const parsed = parseSearchResponse(data);
        return formatSearchResult(parsed);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        if (error instanceof Error && (error as { fatal?: boolean }).fatal) throw error;
        lastError = safeError(error).slice(0, 400);
      }
    }
  }

  throw new Error(`Antigravity Google Search failed: ${lastError}`);
}
